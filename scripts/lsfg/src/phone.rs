//! LSFG on the phone's Vulkan, running the plan of `plan.rs` over frames the player's OpenGL drew into shared buffers,
//! and leaving the frames it makes in others for OpenGL to show. No frame passes through the processor.
//!
//! Nothing here waits for the card except an input buffer still being read: a frame that isn't done when it is due is
//! the player's to skip.

use std::collections::{HashMap, VecDeque};
use std::os::fd::{AsRawFd, FromRawFd, IntoRawFd, OwnedFd};
use std::path::Path;

use ash::vk;

use crate::cut::is_cut;
use crate::egl::{Buffer as Shared, Egl, Image as EglImage};
use crate::plan::{self, Buffer, Plan, Quality};
use crate::vulkan::{self, Gpu, HostBuffer, Image, Network, Result, fail, layers, whole};

/// Source frames' pictures being copied in at once: one being read while the next is drawn, and one to spare.
pub const INPUTS: usize = 3;
/// Source frames' work in flight, and how many back a scene cut can still be asked about.
const RING: usize = 8;
const THUMB: (u32, u32) = (64, 36);

/// An image whose memory is a buffer OpenGL draws into or from.
struct Picture {
    shared: Shared,
    image: vk::Image,
    memory: vk::DeviceMemory,
    texture: Option<(u32, EglImage)>,
}

struct Turn {
    command: vk::CommandBuffer,
    fence: vk::Fence,
    semaphore: vk::Semaphore,
    thumb: HostBuffer,
    /// The push this turn's thumbnail belongs to.
    number: u64,
}

struct Output {
    picture: Picture,
    command: vk::CommandBuffer,
    fence: vk::Fence,
}

pub struct Engine {
    // Keeps the loader in memory for as long as anything from it is used.
    _entry: ash::Entry,
    instance: ash::Instance,
    gpu: Gpu,
    semaphore_fd: ash::khr::external_semaphore_fd::Device,
    queue: vk::Queue,
    quality: Quality,
    width: u32,
    height: u32,
    net: Network,
    /// A thumbnail of the source frame, to find cuts by.
    small: Image,
    command_pool: vk::CommandPool,
    inputs: Vec<Picture>,
    /// The turn that last read each input, so it isn't drawn into while still being read.
    input_turns: [Option<usize>; INPUTS],
    turns: Vec<Turn>,
    outputs: Vec<Output>,
    free: VecDeque<usize>,
    /// Source steps run so far; the plan's turn, and the thumbnails' names.
    pushes: u64,
    egl: Option<Egl>,
}

/// The `LSFG` bundle the PC made: the translated shaders by their resource ids.
fn read_bundle(path: &Path) -> Result<HashMap<u32, Vec<u32>>> {
    let data = std::fs::read(path).map_err(|error| format!("cannot read the shaders: {error}"))?;
    let word = |at: usize| data.get(at..at + 4).map(|bytes| u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]));
    let bad = || "the shaders from the PC are damaged".to_string();
    if data.get(..4) != Some(b"LSFG") || word(4) != Some(1) {
        return Err(bad());
    }
    let mut at = 12;
    let mut shaders = HashMap::new();
    for _ in 0..word(8).ok_or_else(bad)? {
        let (id, length) = (word(at).ok_or_else(bad)?, word(at + 4).ok_or_else(bad)? as usize);
        let code = data.get(at + 8..at + 8 + length).ok_or_else(bad)?;
        shaders.insert(id, ash::util::read_spv(&mut std::io::Cursor::new(code)).map_err(|_| bad())?);
        at += 8 + length;
    }
    Ok(shaders)
}

impl Engine {
    /// Compiles every shader, which takes seconds the first time, so it isn't called on the player's thread.
    pub fn new(width: u32, height: u32, quality: Quality, outputs: usize, bundle: &Path, cache: &Path) -> Result<Self> {
        let shaders = read_bundle(bundle)?;
        // SAFETY: every handle is made here, used while the engine lives, and destroyed in `drop`.
        unsafe {
            let entry = ash::Entry::load().map_err(fail("no Vulkan"))?;
            let app = vk::ApplicationInfo::default().api_version(vk::API_VERSION_1_1);
            let instance = entry.create_instance(&vk::InstanceCreateInfo::default().application_info(&app), None).map_err(fail("Vulkan"))?;
            let (gpu, family, null_descriptors) = match Self::open_card(&instance) {
                Ok(card) => card,
                Err(error) => {
                    instance.destroy_instance(None);
                    return Err(error);
                }
            };
            let mut engine = Self {
                semaphore_fd: ash::khr::external_semaphore_fd::Device::new(&instance, &gpu.device),
                queue: gpu.device.get_device_queue(family, 0),
                _entry: entry,
                instance,
                gpu,
                quality,
                width,
                height,
                net: Network::new(Plan::new(width, height, quality)),
                small: Image::default(),
                command_pool: vk::CommandPool::null(),
                inputs: Vec::new(),
                input_turns: [None; INPUTS],
                turns: Vec::new(),
                outputs: Vec::new(),
                free: (0..outputs).collect(),
                pushes: 0,
                egl: None,
            };
            engine.build(family, null_descriptors, &shaders, cache)?;
            Ok(engine)
        }
    }

    unsafe fn open_card(instance: &ash::Instance) -> Result<(Gpu, u32, bool)> {
        // SAFETY: `instance` is live.
        unsafe {
            let physical = *instance.enumerate_physical_devices().map_err(fail("no graphics card"))?.first().ok_or("no graphics card")?;
            let family = instance
                .get_physical_device_queue_family_properties(physical)
                .iter()
                .position(|family| family.queue_flags.contains(vk::QueueFlags::COMPUTE | vk::QueueFlags::GRAPHICS))
                .ok_or("no compute queue")? as u32;
            // The queue family is 0 on every phone this runs on, which the hand-overs below take as given.
            if family != 0 {
                return Err("this phone's graphics card is laid out in a way LSFG doesn't handle".into());
            }
            let needed = [
                ash::android::external_memory_android_hardware_buffer::NAME,
                ash::ext::queue_family_foreign::NAME,
                ash::khr::external_semaphore_fd::NAME,
            ];
            let available = vulkan::extensions(instance, physical)?;
            if let Some(missing) = needed.iter().find(|name| !vulkan::has(&available, name)) {
                return Err(format!("this phone lacks {}", missing.to_string_lossy()));
            }
            let (device, null_descriptors) = vulkan::open_device(instance, physical, family, &needed, false)?;
            Ok((Gpu { device, memory: instance.get_physical_device_memory_properties(physical) }, family, null_descriptors))
        }
    }

    unsafe fn picture(&self) -> Result<Picture> {
        unsafe {
            let shared = Shared::new(self.width, self.height)?;
            let buffers = ash::android::external_memory_android_hardware_buffer::Device::new(&self.instance, &self.gpu.device);
            let mut properties = vk::AndroidHardwareBufferPropertiesANDROID::default();
            buffers.get_android_hardware_buffer_properties(shared.0.cast(), &mut properties).map_err(fail("shared picture"))?;
            let (size, types) = (properties.allocation_size, properties.memory_type_bits);
            let mut external = vk::ExternalMemoryImageCreateInfo::default().handle_types(vk::ExternalMemoryHandleTypeFlags::ANDROID_HARDWARE_BUFFER_ANDROID);
            let info = vk::ImageCreateInfo::default()
                .image_type(vk::ImageType::TYPE_2D)
                .format(vk::Format::R8G8B8A8_UNORM)
                .extent(vk::Extent3D { width: self.width, height: self.height, depth: 1 })
                .mip_levels(1)
                .array_layers(1)
                .samples(vk::SampleCountFlags::TYPE_1)
                .usage(vk::ImageUsageFlags::TRANSFER_SRC | vk::ImageUsageFlags::TRANSFER_DST | vk::ImageUsageFlags::SAMPLED)
                .push_next(&mut external);
            let device = &self.gpu.device;
            let kind = self.gpu.memory_type(types, vk::MemoryPropertyFlags::empty())?;
            let image = device.create_image(&info, None).map_err(fail("shared image"))?;
            let mut import = vk::ImportAndroidHardwareBufferInfoANDROID::default().buffer(shared.0.cast());
            let mut dedicated = vk::MemoryDedicatedAllocateInfo::default().image(image);
            let allocate = vk::MemoryAllocateInfo::default().allocation_size(size).memory_type_index(kind).push_next(&mut import).push_next(&mut dedicated);
            let memory = device.allocate_memory(&allocate, None).map_err(|error| {
                device.destroy_image(image, None);
                fail("shared memory")(error)
            })?;
            device.bind_image_memory(image, memory, 0).map_err(|error| {
                device.destroy_image(image, None);
                device.free_memory(memory, None);
                fail("bind shared image")(error)
            })?;
            Ok(Picture { shared, image, memory, texture: None })
        }
    }

    unsafe fn build(&mut self, family: u32, null_descriptors: bool, shaders: &HashMap<u32, Vec<u32>>, cache: &Path) -> Result<()> {
        unsafe {
            let device = self.gpu.device.clone();
            let kept = std::fs::read(cache).unwrap_or_default();
            // A cache from another driver is ignored by the driver itself.
            let pipelines = device.create_pipeline_cache(&vk::PipelineCacheCreateInfo::default().initial_data(&kept), None).map_err(fail("cache"))?;
            let built = self.net.build(&self.gpu, self.quality, null_descriptors, pipelines, &|id| {
                shaders.get(&id).cloned().ok_or_else(|| format!("shader {id} is missing"))
            });
            if built.is_ok() && let Ok(data) = device.get_pipeline_cache_data(pipelines) {
                // Without it the next opening compiles again, which is all that is lost.
                let _ = std::fs::write(cache, data);
            }
            device.destroy_pipeline_cache(pipelines, None);
            built?;
            self.small = self.gpu.image(THUMB.0, THUMB.1, vk::Format::R8G8B8A8_UNORM)?;

            self.command_pool = device
                .create_command_pool(&vk::CommandPoolCreateInfo::default().queue_family_index(family).flags(vk::CommandPoolCreateFlags::RESET_COMMAND_BUFFER), None)
                .map_err(fail("commands"))?;
            // Every output is free until the first frame is drawn.
            let outputs = self.free.len();
            let commands = device
                .allocate_command_buffers(&vk::CommandBufferAllocateInfo::default().command_pool(self.command_pool).command_buffer_count((RING + outputs + 1) as u32))
                .map_err(fail("commands"))?;
            let signalled = vk::FenceCreateInfo::default().flags(vk::FenceCreateFlags::SIGNALED);
            for &command in commands.iter().take(RING) {
                let turn = Turn {
                    command,
                    fence: device.create_fence(&signalled, None).map_err(fail("fence"))?,
                    semaphore: device.create_semaphore(&vk::SemaphoreCreateInfo::default(), None).map_err(fail("semaphore"))?,
                    thumb: self.gpu.host_buffer(u64::from(THUMB.0 * THUMB.1 * 4), vk::BufferUsageFlags::TRANSFER_DST, vk::MemoryPropertyFlags::empty())?,
                    number: u64::MAX,
                };
                self.turns.push(turn);
            }
            for _ in 0..INPUTS {
                let picture = self.picture()?;
                self.inputs.push(picture);
            }
            for &command in commands.iter().skip(RING).take(outputs) {
                let picture = self.picture()?;
                let fence = device.create_fence(&signalled, None).map_err(fail("fence"))?;
                self.outputs.push(Output { picture, command, fence });
            }
            self.prepare(commands[RING + outputs])
        }
    }

    /// Puts every image in the layout it keeps, black, and hands the shared ones to OpenGL.
    unsafe fn prepare(&self, command: vk::CommandBuffer) -> Result<()> {
        unsafe {
            self.begin(command)?;
            let own = self.net.all_images().chain([self.small.image]).map(|image| (image, true));
            let shared = self.inputs.iter().chain(self.outputs.iter().map(|output| &output.picture)).map(|picture| (picture.image, false));
            for (image, clear) in own.chain(shared) {
                let barrier = [vk::ImageMemoryBarrier::default()
                    .image(image)
                    .old_layout(vk::ImageLayout::UNDEFINED)
                    .new_layout(vk::ImageLayout::GENERAL)
                    .src_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
                    .dst_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
                    .dst_access_mask(vk::AccessFlags::TRANSFER_WRITE)
                    .subresource_range(whole())];
                self.gpu.device.cmd_pipeline_barrier(command, vk::PipelineStageFlags::TOP_OF_PIPE, vk::PipelineStageFlags::TRANSFER, vk::DependencyFlags::empty(), &[], &[], &barrier);
                if clear {
                    self.gpu.device.cmd_clear_color_image(command, image, vk::ImageLayout::GENERAL, &vk::ClearColorValue::default(), &[whole()]);
                }
            }
            self.gpu.device.end_command_buffer(command).map_err(fail("record"))?;
            let list = [command];
            self.gpu.device.queue_submit(self.queue, &[vk::SubmitInfo::default().command_buffers(&list)], vk::Fence::null()).map_err(fail("submit"))?;
            self.gpu.device.queue_wait_idle(self.queue).map_err(fail("the card stopped answering"))
        }
    }

    unsafe fn begin(&self, command: vk::CommandBuffer) -> Result<()> {
        unsafe {
            self.gpu.device
                .begin_command_buffer(command, &vk::CommandBufferBeginInfo::default().flags(vk::CommandBufferUsageFlags::ONE_TIME_SUBMIT))
                .map_err(fail("record"))
        }
    }

    /// Takes a shared image from OpenGL, or gives it back.
    unsafe fn hand_over(&self, command: vk::CommandBuffer, image: vk::Image, family: (u32, u32)) {
        let barrier = [vk::ImageMemoryBarrier::default()
            .image(image)
            .old_layout(vk::ImageLayout::GENERAL)
            .new_layout(vk::ImageLayout::GENERAL)
            .src_queue_family_index(family.0)
            .dst_queue_family_index(family.1)
            .src_access_mask(vk::AccessFlags::MEMORY_WRITE)
            .dst_access_mask(vk::AccessFlags::MEMORY_READ | vk::AccessFlags::MEMORY_WRITE)
            .subresource_range(whole())];
        unsafe {
            self.gpu.device.cmd_pipeline_barrier(command, vk::PipelineStageFlags::ALL_COMMANDS, vk::PipelineStageFlags::ALL_COMMANDS, vk::DependencyFlags::empty(), &[], &[], &barrier);
        }
    }

    /// The OpenGL textures of the shared pictures: the inputs, then the outputs. On the player's thread.
    pub fn attach(&mut self) -> Result<Vec<u32>> {
        let egl = Egl::current()?;
        self.egl = Some(egl);
        let mut textures = Vec::new();
        for picture in self.inputs.iter_mut().chain(self.outputs.iter_mut().map(|output| &mut output.picture)) {
            let made = egl.texture(&picture.shared)?;
            picture.texture = Some(made);
            textures.push(made.0);
        }
        Ok(textures)
    }

    pub fn detach(&mut self) {
        let Some(egl) = self.egl else { return };
        for picture in self.inputs.iter_mut().chain(self.outputs.iter_mut().map(|output| &mut output.picture)) {
            if let Some((texture, image)) = picture.texture.take() {
                egl.forget(texture, image);
            }
        }
        self.egl = None;
    }

    /// Waits until the card has read what input `slot` held, so it may be drawn into again.
    pub fn claim(&mut self, slot: usize) -> Result<()> {
        let Some(turn) = self.input_turns.get(slot).copied().flatten() else { return Ok(()) };
        // SAFETY: the fence belongs to this engine.
        unsafe { self.gpu.device.wait_for_fences(&[self.turns[turn].fence], true, 500_000_000).map_err(fail("the card stopped answering")) }
    }

    /// Takes in the source frame just drawn into input `slot`. `prime` starts afresh, standing the frame in for the ones
    /// before it, which the network also looks at. Returns the frame's number.
    pub fn push(&mut self, slot: usize, prime: bool) -> Result<u64> {
        let egl = self.egl.ok_or("not attached")?;
        // Closed by itself on every way out until Vulkan takes it.
        // SAFETY: the descriptor is new and nobody else's.
        let mut descriptor = egl.fence().map(|fd| unsafe { OwnedFd::from_raw_fd(fd) });
        let times = if prime { self.net.plan.first_pushes } else { 1 };
        for time in 1..=times {
            let number = self.pushes;
            let at = (number % RING as u64) as usize;
            let turn = (number % self.net.plan.period()) as usize;
            // SAFETY: the turn's buffers are used again only after its fence, waited for here.
            unsafe {
                let Turn { command, fence, semaphore, .. } = self.turns[at];
                self.gpu.device.wait_for_fences(&[fence], true, 1_000_000_000).map_err(fail("the card stopped answering"))?;
                let wait = match descriptor.take() {
                    Some(fd) => {
                        let import = vk::ImportSemaphoreFdInfoKHR::default()
                            .semaphore(semaphore)
                            .flags(vk::SemaphoreImportFlags::TEMPORARY)
                            .handle_type(vk::ExternalSemaphoreHandleTypeFlags::SYNC_FD)
                            .fd(fd.as_raw_fd());
                        self.semaphore_fd.import_semaphore_fd(&import).map_err(fail("cannot wait for OpenGL"))?;
                        // Vulkan owns the descriptor from here.
                        let _ = fd.into_raw_fd();
                        true
                    }
                    None => false,
                };
                self.begin(command)?;
                let input = self.inputs[slot].image;
                self.gpu.barrier(command);
                self.hand_over(command, input, (vk::QUEUE_FAMILY_FOREIGN_EXT, 0));
                let copy = [vk::ImageCopy::default()
                    .src_subresource(layers())
                    .dst_subresource(layers())
                    .extent(vk::Extent3D { width: self.width, height: self.height, depth: 1 })];
                let into = self.net.images[self.net.plan.inputs[turn % 2]].image;
                self.gpu.device.cmd_copy_image(command, input, vk::ImageLayout::GENERAL, into, vk::ImageLayout::GENERAL, &copy);
                let corner = |width: u32, height: u32| [vk::Offset3D::default(), vk::Offset3D { x: width as i32, y: height as i32, z: 1 }];
                let blit = [vk::ImageBlit::default()
                    .src_subresource(layers())
                    .src_offsets(corner(self.width, self.height))
                    .dst_subresource(layers())
                    .dst_offsets(corner(THUMB.0, THUMB.1))];
                self.gpu.device.cmd_blit_image(command, input, vk::ImageLayout::GENERAL, self.small.image, vk::ImageLayout::GENERAL, &blit, vk::Filter::LINEAR);
                self.hand_over(command, input, (0, vk::QUEUE_FAMILY_FOREIGN_EXT));
                self.gpu.barrier(command);
                let region = [vk::BufferImageCopy::default().image_subresource(layers()).image_extent(vk::Extent3D { width: THUMB.0, height: THUMB.1, depth: 1 })];
                self.gpu.device.cmd_copy_image_to_buffer(command, self.small.image, vk::ImageLayout::GENERAL, self.turns[at].thumb.buffer, &region);
                self.net.record_source(&self.gpu, command, turn);
                if prime && time == times {
                    self.net.record_clear_state(&self.gpu, command);
                }
                self.gpu.device.end_command_buffer(command).map_err(fail("record"))?;
                self.gpu.device.reset_fences(&[fence]).map_err(fail("fence"))?;
                let commands = [command];
                let waits = [semaphore];
                let stages = [vk::PipelineStageFlags::ALL_COMMANDS];
                let mut submit = vk::SubmitInfo::default().command_buffers(&commands);
                if wait {
                    submit = submit.wait_semaphores(&waits).wait_dst_stage_mask(&stages);
                }
                self.gpu.device.queue_submit(self.queue, &[submit], fence).map_err(fail("submit"))?;
            }
            self.turns[at].number = number;
            self.input_turns[slot] = Some(at);
            self.pushes += 1;
        }
        Ok(self.pushes - 1)
    }

    /// Starts the frame `t` of the way from the last frame but one to the last. None when every output is still in use.
    pub fn draw(&mut self, t: f32) -> Result<Option<usize>> {
        if self.pushes == 0 {
            return Ok(None);
        }
        // SAFETY: an output is recorded again only when it was given back and its fence has signalled.
        unsafe {
            let ready = self.free.iter().position(|&slot| self.gpu.device.get_fence_status(self.outputs[slot].fence) == Ok(true));
            let Some(slot) = ready.and_then(|at| self.free.remove(at)) else { return Ok(None) };
            let turn = ((self.pushes - 1) % self.net.plan.period()) as usize;
            let Output { command, fence, .. } = self.outputs[slot];
            let target = self.outputs[slot].picture.image;
            self.begin(command)?;
            self.gpu.barrier(command);
            for buffer in [Buffer::Plain, Buffer::FirstGamma, Buffer::FirstDelta] {
                let constants = self.quality.constants(buffer, t);
                let bytes = std::slice::from_raw_parts((&raw const constants).cast::<u8>(), size_of::<plan::Constants>());
                self.gpu.device.cmd_update_buffer(command, self.net.constants[&(buffer as u8)].buffer, 0, bytes);
            }
            self.net.record_between(&self.gpu, command, turn);
            self.gpu.barrier(command);
            self.hand_over(command, target, (vk::QUEUE_FAMILY_FOREIGN_EXT, 0));
            let copy = [vk::ImageCopy::default()
                .src_subresource(layers())
                .dst_subresource(layers())
                .extent(vk::Extent3D { width: self.width, height: self.height, depth: 1 })];
            self.gpu.device.cmd_copy_image(command, self.net.images[self.net.plan.output].image, vk::ImageLayout::GENERAL, target, vk::ImageLayout::GENERAL, &copy);
            self.hand_over(command, target, (0, vk::QUEUE_FAMILY_FOREIGN_EXT));
            self.gpu.device.end_command_buffer(command).map_err(fail("record"))?;
            self.gpu.device.reset_fences(&[fence]).map_err(fail("fence"))?;
            let commands = [command];
            self.gpu.device.queue_submit(self.queue, &[vk::SubmitInfo::default().command_buffers(&commands)], fence).map_err(fail("submit"))?;
            Ok(Some(slot))
        }
    }

    pub fn ready(&self, slot: usize) -> bool {
        // SAFETY: the fence belongs to this engine.
        self.outputs.get(slot).is_some_and(|output| unsafe { self.gpu.device.get_fence_status(output.fence) } == Ok(true))
    }

    /// The output is shown or given up. It is used again only after all the others, by when OpenGL has drawn it.
    pub fn give(&mut self, slot: usize) {
        if slot < self.outputs.len() && !self.free.contains(&slot) {
            self.free.push_back(slot);
        }
    }

    /// Whether frame `number` starts another shot than the one before it. False while that isn't known yet.
    pub fn cut(&self, number: u64) -> bool {
        let thumb = |number: u64| {
            let turn = self.turns.get((number % RING as u64) as usize)?;
            // SAFETY: the buffer is mapped and whole, and read only once the card has written it.
            unsafe {
                (turn.number == number && self.gpu.device.get_fence_status(turn.fence) == Ok(true))
                    .then(|| std::slice::from_raw_parts(turn.thumb.at.cast::<u8>(), (THUMB.0 * THUMB.1 * 4) as usize))
            }
        };
        let Some((before, after)) = number.checked_sub(1).and_then(thumb).zip(thumb(number)) else { return false };
        let luma = |pixel: &[u8]| ((u32::from(pixel[0]) * 77 + u32::from(pixel[1]) * 150 + u32::from(pixel[2]) * 29) >> 8) as u8;
        is_cut(before.chunks_exact(4).zip(after.chunks_exact(4)).map(|(a, b)| (luma(a), luma(b))))
    }
}

impl Drop for Engine {
    /// `detach` comes first, on the player's thread: the textures can only be deleted there.
    fn drop(&mut self) {
        // SAFETY: the card is idle, and nothing made here is used again.
        unsafe {
            let device = &self.gpu.device;
            let _ = device.device_wait_idle();
            for turn in &self.turns {
                device.destroy_fence(turn.fence, None);
                device.destroy_semaphore(turn.semaphore, None);
                self.gpu.destroy_buffer(&turn.thumb);
            }
            for output in &self.outputs {
                device.destroy_fence(output.fence, None);
            }
            for picture in self.inputs.iter().chain(self.outputs.iter().map(|output| &output.picture)) {
                device.destroy_image(picture.image, None);
                device.free_memory(picture.memory, None);
            }
            self.net.destroy(&self.gpu);
            self.gpu.destroy_image(&self.small);
            device.destroy_command_pool(self.command_pool, None);
            device.destroy_device(None);
            self.instance.destroy_instance(None);
        }
    }
}

//! LSFG on the phone's Vulkan, running the plan of `plan.rs` over frames the player's OpenGL drew into shared buffers,
//! and leaving the frames it makes in others for OpenGL to show. No frame passes through the processor, and none is
//! copied: the shaders read and write the shared buffers themselves. Only on a phone whose driver doesn't let a shader
//! write into one is a frame drawn beside it and copied over.
//!
//! Every tier the player may step down to is built with the engine, from the same shaders and over the same pictures, so
//! changing tier makes nothing and waits for nothing.
//!
//! Nothing here waits for the card except an input buffer still being read: a frame that isn't done when it is due is
//! the player's to skip.

use std::collections::{HashMap, VecDeque};
use std::os::fd::{AsRawFd, FromRawFd, IntoRawFd, OwnedFd};
use std::path::Path;

use ash::vk;

use crate::bundle;
use crate::cut::is_cut;
use crate::egl::{Buffer as Shared, Egl, GPU_DATA_BUFFER, Image as EglImage};
use crate::frames::{Feed, Frames, Rhythm};
use crate::plan::{Format, Plan, Quality, Texture};
use crate::probe;
use crate::stopwatch::Stopwatch;
use crate::vulkan::{Between, Gpu, HostBuffer, Images, Kernels, Network, Result, WORK, change, fail, layers};

/// Source frames' pictures: the two being compared, those of the next two frames while the card is behind, and one the
/// player draws into. `FrameMaker` in the app has the same number.
pub const INPUTS: usize = 5;
/// Source frames' work in flight, and how many back a scene cut can still be asked about.
const RING: usize = 8;
const THUMB: (u32, u32) = (64, 36);
const PICTURE: vk::Format = vk::Format::R8G8B8A8_UNORM;

/// What the card does with a shared picture.
#[derive(Clone, Copy, PartialEq)]
enum Role {
    Input,
    /// The shaders write into it.
    Drawn,
    /// What they drew is copied into it.
    Copied,
}

impl Role {
    fn usage(self) -> vk::ImageUsageFlags {
        match self {
            Role::Input => vk::ImageUsageFlags::SAMPLED | vk::ImageUsageFlags::TRANSFER_SRC,
            Role::Drawn => vk::ImageUsageFlags::SAMPLED | vk::ImageUsageFlags::STORAGE,
            Role::Copied => vk::ImageUsageFlags::SAMPLED | vk::ImageUsageFlags::TRANSFER_DST,
        }
    }
}

/// An image whose memory is a buffer OpenGL draws into or from.
struct Picture {
    shared: Shared,
    image: vk::Image,
    memory: vk::DeviceMemory,
    view: vk::ImageView,
    texture: Option<(u32, EglImage)>,
}

struct Turn {
    command: vk::CommandBuffer,
    fence: vk::Fence,
    semaphore: vk::Semaphore,
    thumb: HostBuffer,
    /// The push this turn's thumbnail belongs to.
    number: u64,
    /// The tier whose time this turn took and nobody has read yet.
    timed: Option<usize>,
}

struct Output {
    picture: Picture,
    command: vk::CommandBuffer,
    fence: vk::Fence,
    /// As a turn's.
    timed: Option<usize>,
}

/// Nanoseconds a tier last took over a source frame, and over one of the frames made of it.
#[derive(Clone, Copy, Default)]
struct Times {
    source: Option<u64>,
    made: Option<u64>,
}

pub struct Engine {
    // Keeps the loader in memory for as long as anything from it is used.
    _entry: ash::Entry,
    instance: ash::Instance,
    physical: vk::PhysicalDevice,
    gpu: Gpu,
    semaphore_fd: ash::khr::external_semaphore_fd::Device,
    /// The family of the one queue, which shared pictures are handed to and from.
    family: u32,
    queue: vk::Queue,
    width: u32,
    height: u32,
    kernels: Kernels,
    /// The networks, the heaviest first.
    tiers: Vec<Network>,
    frames: Frames,
    /// A thumbnail of the source frame, to find cuts by, and after it what is drawn into before a copy, if that is needed.
    own: Images,
    command_pool: vk::CommandPool,
    inputs: Vec<Picture>,
    /// The turn that gave each input back to OpenGL.
    input_turns: [Option<usize>; INPUTS],
    turns: Vec<Turn>,
    outputs: Vec<Output>,
    free: VecDeque<usize>,
    /// Source frames taken in so far, which name the thumbnails.
    pushes: u64,
    /// The turns' pieces of work, and after them the outputs'.
    stopwatch: Option<Stopwatch>,
    times: Vec<Times>,
    egl: Option<Egl>,
}

impl Engine {
    /// `tiers` are what the player may step down to, the heaviest first; it starts with that one. Compiles every shader,
    /// which takes seconds the first time, so it isn't called on the player's thread.
    pub fn new(width: u32, height: u32, tiers: &[Quality], outputs: usize, bundle: &Path, cache: &Path) -> Result<Self> {
        let shaders = bundle::read(&std::fs::read(bundle).map_err(|error| format!("cannot read the shaders: {error}"))?)?;
        // SAFETY: every handle is made here, used while the engine lives, and destroyed in `drop`.
        unsafe {
            let entry = ash::Entry::load().map_err(fail("no Vulkan"))?;
            let version = probe::instance_version(&entry)?;
            let app = vk::ApplicationInfo::default().api_version(version);
            let instance = entry.create_instance(&vk::InstanceCreateInfo::default().application_info(&app), None).map_err(fail("Vulkan"))?;
            let (physical, gpu, family) = match Self::open_card(&instance, version) {
                Ok(card) => card,
                Err(error) => {
                    instance.destroy_instance(None);
                    return Err(error);
                }
            };
            let tiers: Vec<Network> = tiers.iter().map(|&quality| Network::new(Plan::new(width, height, quality), quality)).collect();
            let rhythms = tiers.iter().map(|net| Rhythm { period: net.plan.period(), first_pushes: net.plan.first_pushes }).collect();
            let times = vec![Times::default(); tiers.len()];
            let mut engine = Self {
                semaphore_fd: ash::khr::external_semaphore_fd::Device::new(&instance, &gpu.device),
                queue: gpu.device.get_device_queue(family, 0),
                _entry: entry,
                instance,
                physical,
                gpu,
                family,
                width,
                height,
                kernels: Kernels::default(),
                tiers,
                frames: Frames::new(rhythms),
                own: Images::default(),
                command_pool: vk::CommandPool::null(),
                inputs: Vec::new(),
                input_turns: [None; INPUTS],
                turns: Vec::new(),
                outputs: Vec::new(),
                free: (0..outputs).collect(),
                pushes: 0,
                stopwatch: None,
                times,
                egl: None,
            };
            engine.build(&shaders, cache)?;
            Ok(engine)
        }
    }

    unsafe fn open_card(instance: &ash::Instance, version: u32) -> Result<(vk::PhysicalDevice, Gpu, u32)> {
        // SAFETY: `instance` is live, and was made for `version`.
        unsafe {
            let physical = *instance.enumerate_physical_devices().map_err(fail("no graphics card"))?.first().ok_or("no graphics card")?;
            let families = instance.get_physical_device_queue_family_properties(physical);
            let family = probe::queue_family(&families, vk::QueueFlags::COMPUTE | vk::QueueFlags::GRAPHICS).ok_or("no compute queue")?;
            let needed = [ash::android::external_memory_android_hardware_buffer::NAME, ash::ext::queue_family_foreign::NAME, ash::khr::external_semaphore_fd::NAME];
            let card = probe::open(instance, version, physical, family, &needed)?;
            Ok((physical, Gpu::new(instance, physical, card)?, family))
        }
    }

    /// What the buffer of a picture that shaders write into must be made for, or None on a driver that has no such thing.
    unsafe fn drawn_usage(&self) -> Option<u64> {
        // SAFETY: the instance and its card are live, and the structures chained belong to an extension that is on.
        unsafe {
            let mut external = vk::PhysicalDeviceExternalImageFormatInfo::default().handle_type(vk::ExternalMemoryHandleTypeFlags::ANDROID_HARDWARE_BUFFER_ANDROID);
            let info = vk::PhysicalDeviceImageFormatInfo2::default()
                .format(PICTURE)
                .ty(vk::ImageType::TYPE_2D)
                .tiling(vk::ImageTiling::OPTIMAL)
                .usage(Role::Drawn.usage())
                .push_next(&mut external);
            let mut wanted = vk::AndroidHardwareBufferUsageANDROID::default();
            let mut found = vk::ImageFormatProperties2::default().push_next(&mut wanted);
            self.instance.get_physical_device_image_format_properties2(self.physical, &info, &mut found).ok()?;
            let largest = found.image_format_properties.max_extent;
            (largest.width >= self.width && largest.height >= self.height).then_some(wanted.android_hardware_buffer_usage | GPU_DATA_BUFFER)
        }
    }

    unsafe fn picture(&self, role: Role, more: u64) -> Result<Picture> {
        // SAFETY: every handle is made here before it is used, and freed again when a later step fails.
        unsafe {
            let shared = Shared::new(self.width, self.height, more)?;
            let device = &self.gpu.device;
            let buffers = ash::android::external_memory_android_hardware_buffer::Device::new(&self.instance, device);
            let mut format = vk::AndroidHardwareBufferFormatPropertiesANDROID::default();
            let mut properties = vk::AndroidHardwareBufferPropertiesANDROID::default().push_next(&mut format);
            buffers.get_android_hardware_buffer_properties(shared.0.cast(), &mut properties).map_err(fail("shared picture"))?;
            let (size, types) = (properties.allocation_size, properties.memory_type_bits);
            if role == Role::Drawn && !probe::drawable(PICTURE, format.format, format.format_features) {
                return Err("the driver doesn't let shaders write into a shared picture".into());
            }
            let mut external = vk::ExternalMemoryImageCreateInfo::default().handle_types(vk::ExternalMemoryHandleTypeFlags::ANDROID_HARDWARE_BUFFER_ANDROID);
            let info = vk::ImageCreateInfo::default()
                .image_type(vk::ImageType::TYPE_2D)
                .format(PICTURE)
                .extent(vk::Extent3D { width: self.width, height: self.height, depth: 1 })
                .mip_levels(1)
                .array_layers(1)
                .samples(vk::SampleCountFlags::TYPE_1)
                .usage(role.usage())
                .push_next(&mut external);
            let kind = self.gpu.memory_type(types, vk::MemoryPropertyFlags::DEVICE_LOCAL).or_else(|_| self.gpu.memory_type(types, vk::MemoryPropertyFlags::empty()))?;
            let image = device.create_image(&info, None).map_err(fail("shared image"))?;
            let mut import = vk::ImportAndroidHardwareBufferInfoANDROID::default().buffer(shared.0.cast());
            let mut dedicated = vk::MemoryDedicatedAllocateInfo::default().image(image);
            let allocate = vk::MemoryAllocateInfo::default().allocation_size(size).memory_type_index(kind).push_next(&mut import).push_next(&mut dedicated);
            let memory = device.allocate_memory(&allocate, None).map_err(|error| {
                device.destroy_image(image, None);
                fail("shared memory")(error)
            })?;
            let bound = device.bind_image_memory(image, memory, 0).map_err(fail("bind shared image"));
            let view = bound.and_then(|()| self.gpu.view(image, PICTURE)).inspect_err(|_| {
                device.destroy_image(image, None);
                device.free_memory(memory, None);
            })?;
            Ok(Picture { shared, image, memory, view, texture: None })
        }
    }

    unsafe fn pictures(&self, count: usize, role: Role, more: u64) -> Result<Vec<Picture>> {
        let mut made = Vec::new();
        for _ in 0..count {
            // SAFETY: as in `picture`.
            match unsafe { self.picture(role, more) } {
                Ok(picture) => made.push(picture),
                Err(error) => {
                    // SAFETY: nothing has used them yet.
                    made.iter().for_each(|picture| unsafe { self.forget(picture) });
                    return Err(error);
                }
            }
        }
        Ok(made)
    }

    unsafe fn forget(&self, picture: &Picture) {
        // SAFETY: the caller knows that the card no longer uses it.
        unsafe {
            self.gpu.device.destroy_image_view(picture.view, None);
            self.gpu.device.destroy_image(picture.image, None);
            self.gpu.device.free_memory(picture.memory, None);
        }
    }

    unsafe fn build(&mut self, shaders: &HashMap<u32, Vec<u32>>, cache: &Path) -> Result<()> {
        // SAFETY: every handle is made here and used only while the engine lives.
        unsafe {
            let device = self.gpu.device.clone();
            let kept = std::fs::read(cache).unwrap_or_default();
            // A cache from another driver is ignored by the driver itself.
            let pipelines = device.create_pipeline_cache(&vk::PipelineCacheCreateInfo::default().initial_data(&kept), None).map_err(fail("cache"))?;
            let plans: Vec<_> = self.tiers.iter().map(|net| (&net.plan, net.quality)).collect();
            let built = self.kernels.build(&self.gpu, &plans, pipelines, &|id| shaders.get(&id).cloned().ok_or_else(|| format!("shader {id} is missing")));
            if built.is_ok()
                && let Ok(data) = device.get_pipeline_cache_data(pipelines)
                && data != kept
            {
                // Without it the next opening compiles again, which is all that is lost.
                let _ = std::fs::write(cache, data);
            }
            device.destroy_pipeline_cache(pipelines, None);
            built?;

            let info = vk::CommandPoolCreateInfo::default().queue_family_index(self.family).flags(vk::CommandPoolCreateFlags::RESET_COMMAND_BUFFER);
            self.command_pool = device.create_command_pool(&info, None).map_err(fail("commands"))?;
            // Every output is free until the first frame is drawn.
            let outputs = self.free.len();
            let info = vk::CommandBufferAllocateInfo::default().command_pool(self.command_pool).command_buffer_count((RING + outputs + 1) as u32);
            let commands = device.allocate_command_buffers(&info).map_err(fail("commands"))?;
            let signalled = vk::FenceCreateInfo::default().flags(vk::FenceCreateFlags::SIGNALED);
            for &command in commands.iter().take(RING) {
                let turn = Turn {
                    command,
                    fence: device.create_fence(&signalled, None).map_err(fail("fence"))?,
                    semaphore: device.create_semaphore(&vk::SemaphoreCreateInfo::default(), None).map_err(fail("semaphore"))?,
                    thumb: self.gpu.host_buffer(u64::from(THUMB.0 * THUMB.1 * 4), vk::BufferUsageFlags::TRANSFER_DST, vk::MemoryPropertyFlags::empty())?,
                    number: u64::MAX,
                    timed: None,
                };
                self.turns.push(turn);
            }

            self.inputs = self.pictures(INPUTS, Role::Input, 0)?;
            let drawn = self.drawn_usage().and_then(|usage| self.pictures(outputs, Role::Drawn, usage).ok());
            let copies = drawn.is_none();
            let made = match drawn {
                Some(made) => made,
                None => self.pictures(outputs, Role::Copied, 0)?,
            };
            for (picture, &command) in made.into_iter().zip(&commands[RING..]) {
                self.outputs.push(Output { picture, command, fence: vk::Fence::null(), timed: None });
            }
            for output in &mut self.outputs {
                output.fence = device.create_fence(&signalled, None).map_err(fail("fence"))?;
            }
            let clock = self.instance.get_physical_device_queue_family_properties(self.physical)[self.family as usize].timestamp_valid_bits;
            let period = self.instance.get_physical_device_properties(self.physical).limits.timestamp_period;
            self.stopwatch = Stopwatch::new(&device, RING + outputs, clock, period)?;
            let mut own = vec![Texture { width: THUMB.0, height: THUMB.1, format: Format::Rgba8 }];
            if copies {
                own.push(Texture { width: self.width, height: self.height, format: Format::Rgba8 });
            }
            self.gpu.add_images(&mut self.own, own)?;

            let inputs: Vec<_> = self.inputs.iter().map(|picture| picture.view).collect();
            let targets: Vec<_> = self.outputs.iter().map(|output| self.own.list.get(1).map_or(output.picture.view, |own| own.view)).collect();
            for net in &mut self.tiers {
                net.build(&self.gpu, &self.kernels, Some((&inputs, &targets)))?;
            }
            self.prepare(commands[RING + outputs])
        }
    }

    /// Puts every image in the layout it keeps, black, and hands the shared ones to OpenGL.
    unsafe fn prepare(&self, command: vk::CommandBuffer) -> Result<()> {
        // SAFETY: the images are new, and the wait at the end lets nothing overtake this.
        unsafe {
            self.begin(command)?;
            let own: Vec<_> = self.tiers.iter().flat_map(Network::all_images).chain(self.kernels.images()).chain(self.own.list.iter().map(|own| own.image)).collect();
            self.gpu.record_black(command, &own);
            let shared = self.inputs.iter().chain(self.outputs.iter().map(|output| &output.picture));
            let given: Vec<_> = shared
                .map(|picture| {
                    change(picture.image, vk::AccessFlags::empty(), vk::AccessFlags::empty())
                        .old_layout(vk::ImageLayout::UNDEFINED)
                        .src_queue_family_index(self.family)
                        .dst_queue_family_index(vk::QUEUE_FAMILY_FOREIGN_EXT)
                })
                .collect();
            self.gpu.change(command, (vk::PipelineStageFlags::TOP_OF_PIPE, vk::PipelineStageFlags::BOTTOM_OF_PIPE), &given);
            self.gpu.device.end_command_buffer(command).map_err(fail("record"))?;
            self.gpu.device.queue_submit(self.queue, &[vk::SubmitInfo::default().command_buffers(&[command])], vk::Fence::null()).map_err(fail("submit"))?;
            self.gpu.device.queue_wait_idle(self.queue).map_err(fail("the card stopped answering"))
        }
    }

    unsafe fn begin(&self, command: vk::CommandBuffer) -> Result<()> {
        let once = vk::CommandBufferBeginInfo::default().flags(vk::CommandBufferUsageFlags::ONE_TIME_SUBMIT);
        // SAFETY: the card is done with what `command` held.
        unsafe { self.gpu.device.begin_command_buffer(command, &once) }.map_err(fail("record"))
    }

    /// Takes a shared image from OpenGL, for `access` in the stages LSFG works in. The wait for OpenGL ends in the same ones.
    unsafe fn take(&self, command: vk::CommandBuffer, image: vk::Image, access: vk::AccessFlags) {
        let taken = change(image, vk::AccessFlags::empty(), access).src_queue_family_index(vk::QUEUE_FAMILY_FOREIGN_EXT).dst_queue_family_index(self.family);
        // SAFETY: `command` is recording.
        unsafe { self.gpu.change(command, (WORK, WORK), &[taken]) };
    }

    /// Gives a shared image back to OpenGL, with what `access` wrote into it.
    unsafe fn give_back(&self, command: vk::CommandBuffer, image: vk::Image, access: vk::AccessFlags) {
        let given = change(image, access, vk::AccessFlags::empty()).src_queue_family_index(self.family).dst_queue_family_index(vk::QUEUE_FAMILY_FOREIGN_EXT);
        // SAFETY: `command` is recording.
        unsafe { self.gpu.change(command, (WORK, vk::PipelineStageFlags::BOTTOM_OF_PIPE), &[given]) };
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

    /// The tier the next source frame goes to. Makes nothing, and frames already drawn stay as they are.
    pub fn select(&mut self, tier: usize) -> bool {
        self.frames.select(tier)
    }

    /// Waits until the card has read what input `slot` held, so it may be drawn into again.
    pub fn claim(&mut self, slot: usize) -> Result<()> {
        let mut fences: Vec<vk::Fence> = self.input_turns.get(slot).copied().flatten().map(|turn| self.turns[turn].fence).into_iter().collect();
        if self.frames.holds(slot) {
            // Out of its turn: the frame in it may still be drawn from.
            fences = self.turns.iter().map(|turn| turn.fence).chain(self.outputs.iter().map(|output| output.fence)).collect();
        }
        if fences.is_empty() {
            return Ok(());
        }
        // SAFETY: the fences belong to this engine.
        unsafe { self.gpu.device.wait_for_fences(&fences, true, 500_000_000).map_err(fail("the card stopped answering")) }
    }

    /// Takes in the source frame just drawn into input `slot`. `prime` starts afresh, standing the frame in for the ones
    /// before it, which the network also looks at. Returns the frame's number.
    pub fn push(&mut self, slot: usize, prime: bool) -> Result<u64> {
        let egl = self.egl.ok_or("not attached")?;
        // Closed by itself on every way out until Vulkan takes it.
        // SAFETY: the descriptor is new and nobody else's.
        let descriptor = egl.fence().map(|fd| unsafe { OwnedFd::from_raw_fd(fd) });
        let number = self.pushes;
        let at = (number % RING as u64) as usize;
        // SAFETY: the turn's buffers are used again only after its fence, waited for here.
        unsafe {
            let Turn { command, fence, semaphore, .. } = self.turns[at];
            self.gpu.device.wait_for_fences(&[fence], true, 1_000_000_000).map_err(fail("the card stopped answering"))?;
            let wait = match descriptor {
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
            let Feed { tier, runs, released } = self.frames.push(slot, prime);
            let net = &self.tiers[tier];
            self.begin(command)?;
            self.gpu.settle(command);
            self.take(command, self.inputs[slot].image, vk::AccessFlags::SHADER_READ | vk::AccessFlags::TRANSFER_READ);
            if let Some(stopwatch) = &self.stopwatch {
                stopwatch.start(&self.gpu.device, command, at);
            }
            self.record_thumb(command, self.inputs[slot].image, self.turns[at].thumb.buffer);
            // A tier that is shown earlier frames first takes longer than it will from then on.
            self.turns[at].timed = (runs.len() == 1).then_some(tier);
            for run in runs {
                net.record_source(&self.gpu, &self.kernels, command, run.turn, run.slot);
                if run.clears {
                    net.record_clear_state(&self.gpu, command);
                }
            }
            for &slot in &released {
                self.give_back(command, self.inputs[slot].image, vk::AccessFlags::empty());
                self.input_turns[slot] = Some(at);
            }
            if let Some(stopwatch) = &self.stopwatch {
                stopwatch.stop(&self.gpu.device, command, at);
            }
            self.gpu.device.end_command_buffer(command).map_err(fail("record"))?;
            self.gpu.device.reset_fences(&[fence]).map_err(fail("fence"))?;
            let (commands, waits, stages) = ([command], [semaphore], [WORK]);
            let mut submit = vk::SubmitInfo::default().command_buffers(&commands);
            if wait {
                submit = submit.wait_semaphores(&waits).wait_dst_stage_mask(&stages);
            }
            self.gpu.device.queue_submit(self.queue, &[submit], fence).map_err(fail("submit"))?;
        }
        self.turns[at].number = number;
        self.pushes += 1;
        Ok(number)
    }

    /// Records the making of a frame's thumbnail and its way to the processor.
    unsafe fn record_thumb(&self, command: vk::CommandBuffer, input: vk::Image, buffer: vk::Buffer) {
        // SAFETY: `command` is recording, and has taken `input`.
        unsafe {
            let small = self.own.list[0].image;
            let corner = |width: u32, height: u32| [vk::Offset3D::default(), vk::Offset3D { x: width as i32, y: height as i32, z: 1 }];
            let blit = [vk::ImageBlit::default()
                .src_subresource(layers())
                .src_offsets(corner(self.width, self.height))
                .dst_subresource(layers())
                .dst_offsets(corner(THUMB.0, THUMB.1))];
            self.gpu.device.cmd_blit_image(command, input, vk::ImageLayout::GENERAL, small, vk::ImageLayout::GENERAL, &blit, vk::Filter::LINEAR);
            let transfer = (vk::PipelineStageFlags::TRANSFER, vk::PipelineStageFlags::TRANSFER);
            self.gpu.change(command, transfer, &[change(small, vk::AccessFlags::TRANSFER_WRITE, vk::AccessFlags::TRANSFER_READ)]);
            let region = [vk::BufferImageCopy::default().image_subresource(layers()).image_extent(vk::Extent3D { width: THUMB.0, height: THUMB.1, depth: 1 })];
            self.gpu.device.cmd_copy_image_to_buffer(command, small, vk::ImageLayout::GENERAL, buffer, &region);
            let read = [vk::BufferMemoryBarrier::default()
                .buffer(buffer)
                .size(vk::WHOLE_SIZE)
                .src_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
                .dst_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
                .src_access_mask(vk::AccessFlags::TRANSFER_WRITE)
                .dst_access_mask(vk::AccessFlags::HOST_READ)];
            let to_host = (vk::PipelineStageFlags::TRANSFER, vk::PipelineStageFlags::HOST);
            self.gpu.device.cmd_pipeline_barrier(command, to_host.0, to_host.1, vk::DependencyFlags::empty(), &[], &read, &[]);
        }
    }

    /// Starts the frame `t` of the way from the last frame but one to the last. None when every output is still in use.
    pub fn draw(&mut self, t: f32) -> Result<Option<usize>> {
        let Some(pair) = self.frames.pair() else { return Ok(None) };
        // SAFETY: an output is recorded again, and its descriptors changed, only when it was given back and its fence has
        // signalled.
        unsafe {
            let ready = self.free.iter().position(|&slot| self.gpu.device.get_fence_status(self.outputs[slot].fence) == Ok(true));
            let Some(slot) = ready.and_then(|at| self.free.remove(at)) else { return Ok(None) };
            self.outputs[slot].timed = Some(pair.tier);
            let Output { command, fence, ref picture, .. } = self.outputs[slot];
            let net = &self.tiers[pair.tier];
            let between = Between { previous: self.inputs[pair.previous].view, newest: self.inputs[pair.newest].view, output: slot };
            self.begin(command)?;
            net.record_time(&self.gpu, command, t);
            let drawn = self.own.list.get(1).map(|own| own.image);
            let written = if drawn.is_some() { vk::AccessFlags::TRANSFER_WRITE } else { vk::AccessFlags::SHADER_WRITE };
            self.take(command, picture.image, written);
            if let Some(stopwatch) = &self.stopwatch {
                stopwatch.start(&self.gpu.device, command, RING + slot);
            }
            net.record_between(&self.gpu, &self.kernels, command, pair.turn, Some(between));
            if let Some(drawn) = drawn {
                let copied = (vk::PipelineStageFlags::COMPUTE_SHADER, vk::PipelineStageFlags::TRANSFER);
                self.gpu.change(command, copied, &[change(drawn, vk::AccessFlags::SHADER_WRITE, vk::AccessFlags::TRANSFER_READ)]);
                let copy = [vk::ImageCopy::default().src_subresource(layers()).dst_subresource(layers()).extent(vk::Extent3D {
                    width: self.width,
                    height: self.height,
                    depth: 1,
                })];
                self.gpu.device.cmd_copy_image(command, drawn, vk::ImageLayout::GENERAL, picture.image, vk::ImageLayout::GENERAL, &copy);
            }
            self.give_back(command, picture.image, written);
            if let Some(stopwatch) = &self.stopwatch {
                stopwatch.stop(&self.gpu.device, command, RING + slot);
            }
            self.gpu.device.end_command_buffer(command).map_err(fail("record"))?;
            self.gpu.device.reset_fences(&[fence]).map_err(fail("fence"))?;
            self.gpu.device.queue_submit(self.queue, &[vk::SubmitInfo::default().command_buffers(&[command])], fence).map_err(fail("submit"))?;
            Ok(Some(slot))
        }
    }

    /// Nanoseconds the card takes, as last measured, over a source frame of `tier` and the `made` frames drawn after it. None
    /// when it was measured no more since the last call, or can't be.
    pub fn cost(&mut self, tier: usize, made: f32) -> Option<u64> {
        let (device, stopwatch) = (&self.gpu.device, self.stopwatch.as_ref()?);
        // SAFETY: only what its fence says is done is read.
        let read = |timed: &mut Option<usize>, fence, at| unsafe {
            if timed.is_none() || device.get_fence_status(fence) != Ok(true) {
                return None;
            }
            Some((timed.take()?, stopwatch.read(device, at)?))
        };
        for (at, turn) in self.turns.iter_mut().enumerate() {
            if let Some((tier, time)) = read(&mut turn.timed, turn.fence, at) {
                self.times[tier].source = Some(time);
            }
        }
        for (slot, output) in self.outputs.iter_mut().enumerate() {
            if let Some((tier, time)) = read(&mut output.timed, output.fence, RING + slot) {
                self.times[tier].made = Some(time);
            }
        }
        let times = self.times.get_mut(tier)?;
        let made = made * times.made? as f32;
        Some(times.source.take()? + made as u64)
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
        let luma = |pixel: &[u8; 4]| ((u32::from(pixel[0]) * 77 + u32::from(pixel[1]) * 150 + u32::from(pixel[2]) * 29) >> 8) as u8;
        is_cut(before.as_chunks().0.iter().zip(after.as_chunks().0).map(|(a, b)| (luma(a), luma(b))))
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
            for net in &self.tiers {
                net.destroy(&self.gpu);
            }
            for picture in self.inputs.iter().chain(self.outputs.iter().map(|output| &output.picture)) {
                self.forget(picture);
            }
            if let Some(stopwatch) = &self.stopwatch {
                stopwatch.destroy(device);
            }
            self.kernels.destroy(&self.gpu);
            self.gpu.destroy_images(&self.own);
            device.destroy_command_pool(self.command_pool, None);
            device.destroy_device(None);
            self.instance.destroy_instance(None);
        }
    }
}

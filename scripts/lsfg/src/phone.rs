//! LSFG on the phone's Vulkan, running the plan of `plan.rs` over frames the player's OpenGL drew into shared buffers,
//! and leaving the frames it makes in others for OpenGL to show. No frame passes through the processor.
//!
//! Nothing here waits for the card except an input buffer still being read: a frame that isn't done when it is due is
//! the player's to skip.

use std::collections::{HashMap, VecDeque};
use std::ffi::{CStr, c_void};
use std::path::Path;

use ash::vk;

use crate::cut::is_cut;
use crate::egl::{Buffer as Shared, Egl, Image as EglImage};
use crate::plan::{self, Buffer, Format, PERIOD, Plan, Quality, Sampler, Step};

pub type Result<T> = std::result::Result<T, String>;

/// Source frames' pictures being copied in at once: one being read while the next is drawn, and one to spare.
pub const INPUTS: usize = 3;
/// Source frames' work in flight, and how many back a scene cut can still be asked about.
const RING: usize = 8;
const THUMB: (u32, u32) = (64, 36);

fn fail<E: std::fmt::Debug>(what: &'static str) -> impl Fn(E) -> String {
    move |error| format!("{what}: {error:?}")
}

struct Image {
    image: vk::Image,
    memory: vk::DeviceMemory,
    view: vk::ImageView,
}

/// An image whose memory is a buffer OpenGL draws into or from.
struct Picture {
    shared: Shared,
    image: vk::Image,
    memory: vk::DeviceMemory,
    texture: Option<(u32, EglImage)>,
}

struct HostBuffer {
    buffer: vk::Buffer,
    memory: vk::DeviceMemory,
    at: *mut c_void,
}

struct Built {
    layout: vk::PipelineLayout,
    set_layout: vk::DescriptorSetLayout,
    pipeline: vk::Pipeline,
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
    device: ash::Device,
    semaphore_fd: ash::khr::external_semaphore_fd::Device,
    queue: vk::Queue,
    memory_types: vk::PhysicalDeviceMemoryProperties,
    quality: Quality,
    plan: Plan,
    width: u32,
    height: u32,
    images: Vec<Image>,
    empty: Image,
    small: Image,
    constants: HashMap<u8, HostBuffer>,
    samplers: [vk::Sampler; 3],
    built: HashMap<usize, Built>,
    descriptor_pool: vk::DescriptorPool,
    command_pool: vk::CommandPool,
    source_sets: Vec<Vec<vk::DescriptorSet>>,
    between_sets: Vec<Vec<vk::DescriptorSet>>,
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

fn whole() -> vk::ImageSubresourceRange {
    vk::ImageSubresourceRange::default().aspect_mask(vk::ImageAspectFlags::COLOR).level_count(1).layer_count(1)
}

fn layers() -> vk::ImageSubresourceLayers {
    vk::ImageSubresourceLayers::default().aspect_mask(vk::ImageAspectFlags::COLOR).layer_count(1)
}

impl Engine {
    /// Compiles every shader, which takes seconds the first time, so it isn't called on the player's thread.
    pub fn new(width: u32, height: u32, quality: Quality, outputs: usize, bundle: &Path, cache: &Path) -> Result<Self> {
        let shaders = read_bundle(bundle)?;
        let plan = Plan::new(width, height, quality);
        // SAFETY: every handle is made here, used while the engine lives, and destroyed in `drop`.
        unsafe {
            let entry = ash::Entry::load().map_err(fail("no Vulkan"))?;
            let app = vk::ApplicationInfo::default().api_version(vk::API_VERSION_1_1);
            let instance = entry.create_instance(&vk::InstanceCreateInfo::default().application_info(&app), None).map_err(fail("Vulkan"))?;
            let physical = *instance.enumerate_physical_devices().map_err(fail("no graphics card"))?.first().ok_or("no graphics card")?;
            let family = instance
                .get_physical_device_queue_family_properties(physical)
                .iter()
                .position(|family| family.queue_flags.contains(vk::QueueFlags::COMPUTE | vk::QueueFlags::GRAPHICS))
                .ok_or("no compute queue")? as u32;
            let available = instance.enumerate_device_extension_properties(physical).map_err(fail("extensions"))?;
            let has = |name: &CStr| available.iter().any(|extension| extension.extension_name_as_c_str() == Ok(name));
            let needed = [
                ash::android::external_memory_android_hardware_buffer::NAME,
                ash::ext::queue_family_foreign::NAME,
                ash::khr::external_semaphore_fd::NAME,
            ];
            if let Some(missing) = needed.iter().find(|name| !has(name)) {
                return Err(format!("this phone lacks {}", missing.to_string_lossy()));
            }
            let robust = has(ash::ext::robustness2::NAME);
            // Ask for whatever the card has.
            let mut v11 = vk::PhysicalDeviceVulkan11Features::default();
            let mut v12 = vk::PhysicalDeviceVulkan12Features::default();
            let mut nulls = vk::PhysicalDeviceRobustness2FeaturesEXT::default();
            let mut features = vk::PhysicalDeviceFeatures2::default().push_next(&mut v11).push_next(&mut v12);
            if robust {
                features = features.push_next(&mut nulls);
            }
            instance.get_physical_device_features2(physical, &mut features);
            features.features.robust_buffer_access = vk::FALSE;
            let priority = [1.0];
            let queues = [vk::DeviceQueueCreateInfo::default().queue_family_index(family).queue_priorities(&priority)];
            let mut extensions: Vec<_> = needed.iter().map(|name| name.as_ptr()).collect();
            if robust {
                extensions.push(ash::ext::robustness2::NAME.as_ptr());
            }
            let info = vk::DeviceCreateInfo::default().queue_create_infos(&queues).enabled_extension_names(&extensions).push_next(&mut features);
            let device = instance.create_device(physical, &info, None).map_err(fail("device"))?;
            let null_descriptors = robust && nulls.null_descriptor == vk::TRUE;

            let mut engine = Self {
                semaphore_fd: ash::khr::external_semaphore_fd::Device::new(&instance, &device),
                queue: device.get_device_queue(family, 0),
                memory_types: instance.get_physical_device_memory_properties(physical),
                _entry: entry,
                instance,
                device,
                quality,
                width,
                height,
                plan,
                images: Vec::new(),
                empty: Image { image: vk::Image::null(), memory: vk::DeviceMemory::null(), view: vk::ImageView::null() },
                small: Image { image: vk::Image::null(), memory: vk::DeviceMemory::null(), view: vk::ImageView::null() },
                constants: HashMap::new(),
                samplers: [vk::Sampler::null(); 3],
                built: HashMap::new(),
                descriptor_pool: vk::DescriptorPool::null(),
                command_pool: vk::CommandPool::null(),
                source_sets: Vec::new(),
                between_sets: Vec::new(),
                inputs: Vec::new(),
                input_turns: [None; INPUTS],
                turns: Vec::new(),
                outputs: Vec::new(),
                free: (0..outputs).collect(),
                pushes: 0,
                egl: None,
            };
            // The queue family is 0 on every phone this runs on, which the hand-overs below take as given.
            if family != 0 {
                return Err("this phone's graphics card is laid out in a way LSFG doesn't handle".into());
            }
            engine.build(family, null_descriptors, &shaders, cache)?;
            Ok(engine)
        }
    }

    unsafe fn memory_type(&self, allowed: u32, wanted: vk::MemoryPropertyFlags) -> Result<u32> {
        (0..self.memory_types.memory_type_count)
            .find(|&i| allowed & (1 << i) != 0 && self.memory_types.memory_types[i as usize].property_flags.contains(wanted))
            .ok_or_else(|| "no suitable graphics memory".into())
    }

    unsafe fn image(&self, width: u32, height: u32, format: vk::Format) -> Result<Image> {
        unsafe {
            let info = vk::ImageCreateInfo::default()
                .image_type(vk::ImageType::TYPE_2D)
                .format(format)
                .extent(vk::Extent3D { width, height, depth: 1 })
                .mip_levels(1)
                .array_layers(1)
                .samples(vk::SampleCountFlags::TYPE_1)
                .usage(vk::ImageUsageFlags::STORAGE | vk::ImageUsageFlags::SAMPLED | vk::ImageUsageFlags::TRANSFER_SRC | vk::ImageUsageFlags::TRANSFER_DST);
            let image = self.device.create_image(&info, None).map_err(fail("image"))?;
            let needs = self.device.get_image_memory_requirements(image);
            let kind = self.memory_type(needs.memory_type_bits, vk::MemoryPropertyFlags::DEVICE_LOCAL)?;
            let memory = self
                .device
                .allocate_memory(&vk::MemoryAllocateInfo::default().allocation_size(needs.size).memory_type_index(kind), None)
                .map_err(fail("image memory"))?;
            self.device.bind_image_memory(image, memory, 0).map_err(fail("bind image"))?;
            let view = vk::ImageViewCreateInfo::default().image(image).view_type(vk::ImageViewType::TYPE_2D).format(format).subresource_range(whole());
            let view = self.device.create_image_view(&view, None).map_err(fail("image view"))?;
            Ok(Image { image, memory, view })
        }
    }

    unsafe fn picture(&self) -> Result<Picture> {
        unsafe {
            let shared = Shared::new(self.width, self.height)?;
            let buffers = ash::android::external_memory_android_hardware_buffer::Device::new(&self.instance, &self.device);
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
            let image = self.device.create_image(&info, None).map_err(fail("shared image"))?;
            let mut import = vk::ImportAndroidHardwareBufferInfoANDROID::default().buffer(shared.0.cast());
            let mut dedicated = vk::MemoryDedicatedAllocateInfo::default().image(image);
            let kind = self.memory_type(types, vk::MemoryPropertyFlags::empty())?;
            let allocate = vk::MemoryAllocateInfo::default().allocation_size(size).memory_type_index(kind).push_next(&mut import).push_next(&mut dedicated);
            let memory = self.device.allocate_memory(&allocate, None).map_err(fail("shared memory"))?;
            self.device.bind_image_memory(image, memory, 0).map_err(fail("bind shared image"))?;
            Ok(Picture { shared, image, memory, texture: None })
        }
    }

    unsafe fn host_buffer(&self, size: u64, usage: vk::BufferUsageFlags) -> Result<HostBuffer> {
        unsafe {
            let buffer = self.device.create_buffer(&vk::BufferCreateInfo::default().size(size).usage(usage), None).map_err(fail("buffer"))?;
            let needs = self.device.get_buffer_memory_requirements(buffer);
            let kind = self.memory_type(needs.memory_type_bits, vk::MemoryPropertyFlags::HOST_VISIBLE | vk::MemoryPropertyFlags::HOST_COHERENT)?;
            let memory = self
                .device
                .allocate_memory(&vk::MemoryAllocateInfo::default().allocation_size(needs.size).memory_type_index(kind), None)
                .map_err(fail("buffer memory"))?;
            self.device.bind_buffer_memory(buffer, memory, 0).map_err(fail("bind buffer"))?;
            let at = self.device.map_memory(memory, 0, vk::WHOLE_SIZE, vk::MemoryMapFlags::empty()).map_err(fail("map"))?;
            Ok(HostBuffer { buffer, memory, at })
        }
    }

    unsafe fn build(&mut self, family: u32, null_descriptors: bool, shaders: &HashMap<u32, Vec<u32>>, cache: &Path) -> Result<()> {
        unsafe {
            let device = self.device.clone();
            let sampler = |mode: vk::SamplerAddressMode, border: vk::BorderColor| {
                let info = vk::SamplerCreateInfo::default()
                    .mag_filter(vk::Filter::LINEAR)
                    .min_filter(vk::Filter::LINEAR)
                    .mipmap_mode(vk::SamplerMipmapMode::LINEAR)
                    .address_mode_u(mode)
                    .address_mode_v(mode)
                    .address_mode_w(mode)
                    .max_lod(vk::LOD_CLAMP_NONE)
                    .border_color(border);
                device.create_sampler(&info, None).map_err(fail("sampler"))
            };
            self.samplers = [
                sampler(vk::SamplerAddressMode::CLAMP_TO_BORDER, vk::BorderColor::FLOAT_TRANSPARENT_BLACK)?,
                sampler(vk::SamplerAddressMode::CLAMP_TO_BORDER, vk::BorderColor::FLOAT_OPAQUE_WHITE)?,
                sampler(vk::SamplerAddressMode::CLAMP_TO_EDGE, vk::BorderColor::FLOAT_TRANSPARENT_BLACK)?,
            ];
            for index in 0..self.plan.textures.len() {
                let texture = self.plan.textures[index];
                let format = match texture.format {
                    Format::Rgba8 => vk::Format::R8G8B8A8_UNORM,
                    Format::R8 => vk::Format::R8_UNORM,
                    Format::Rgba16F => vk::Format::R16G16B16A16_SFLOAT,
                };
                let image = self.image(texture.width, texture.height, format)?;
                self.images.push(image);
            }
            self.empty = self.image(1, 1, vk::Format::R8G8B8A8_UNORM)?;
            self.small = self.image(THUMB.0, THUMB.1, vk::Format::R8G8B8A8_UNORM)?;

            let size = size_of::<plan::Constants>() as u64;
            for buffer in [Buffer::Still, Buffer::Middle, Buffer::Plain, Buffer::FirstGamma, Buffer::FirstDelta] {
                let made = self.host_buffer(size, vk::BufferUsageFlags::UNIFORM_BUFFER | vk::BufferUsageFlags::TRANSFER_DST)?;
                std::ptr::write_unaligned(made.at.cast(), self.quality.constants(buffer, 0.5));
                self.constants.insert(buffer as u8, made);
            }

            self.build_pipelines(shaders, cache)?;
            self.build_sets(null_descriptors)?;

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
                    thumb: self.host_buffer(u64::from(THUMB.0 * THUMB.1 * 4), vk::BufferUsageFlags::TRANSFER_DST)?,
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
            let own = self.images.iter().chain([&self.empty, &self.small]).map(|image| (image.image, true));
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
                self.device.cmd_pipeline_barrier(command, vk::PipelineStageFlags::TOP_OF_PIPE, vk::PipelineStageFlags::TRANSFER, vk::DependencyFlags::empty(), &[], &[], &barrier);
                if clear {
                    self.device.cmd_clear_color_image(command, image, vk::ImageLayout::GENERAL, &vk::ClearColorValue::default(), &[whole()]);
                }
            }
            self.device.end_command_buffer(command).map_err(fail("record"))?;
            let list = [command];
            self.device.queue_submit(self.queue, &[vk::SubmitInfo::default().command_buffers(&list)], vk::Fence::null()).map_err(fail("submit"))?;
            self.device.queue_wait_idle(self.queue).map_err(fail("the card stopped answering"))
        }
    }

    unsafe fn build_pipelines(&mut self, shaders: &HashMap<u32, Vec<u32>>, cache: &Path) -> Result<()> {
        unsafe {
            let ids: Vec<u32> = plan::shaders(self.quality.performance).map(|(id, _)| id).collect();
            let kept = std::fs::read(cache).unwrap_or_default();
            // A cache from another driver is ignored by the driver itself.
            let pipelines = self.device.create_pipeline_cache(&vk::PipelineCacheCreateInfo::default().initial_data(&kept), None).map_err(fail("cache"))?;
            let used: Vec<&Step> = self.plan.source.iter().chain(&self.plan.between).flatten().collect();
            for step in used {
                if self.built.contains_key(&step.shader) {
                    continue;
                }
                let binding = |binding: u32, kind: vk::DescriptorType| {
                    vk::DescriptorSetLayoutBinding::default().binding(binding).descriptor_type(kind).descriptor_count(1).stage_flags(vk::ShaderStageFlags::COMPUTE)
                };
                let mut bindings = Vec::new();
                if step.buffer.is_some() {
                    bindings.push(binding(0, vk::DescriptorType::UNIFORM_BUFFER));
                }
                bindings.extend((0..step.samplers.len() as u32).map(|i| binding(16 + i, vk::DescriptorType::SAMPLER)));
                bindings.extend((0..step.inputs.len() as u32).map(|i| binding(32 + i, vk::DescriptorType::SAMPLED_IMAGE)));
                bindings.extend((0..step.outputs.len() as u32).map(|i| binding(48 + i, vk::DescriptorType::STORAGE_IMAGE)));
                let set_layout = self
                    .device
                    .create_descriptor_set_layout(&vk::DescriptorSetLayoutCreateInfo::default().bindings(&bindings), None)
                    .map_err(fail("set layout"))?;
                let set_layouts = [set_layout];
                let layout = self
                    .device
                    .create_pipeline_layout(&vk::PipelineLayoutCreateInfo::default().set_layouts(&set_layouts), None)
                    .map_err(fail("pipeline layout"))?;
                let id = ids[step.shader];
                let code = shaders.get(&id).ok_or_else(|| format!("shader {id} is missing"))?;
                let module = self.device.create_shader_module(&vk::ShaderModuleCreateInfo::default().code(code), None).map_err(fail("shader"))?;
                let stage = vk::PipelineShaderStageCreateInfo::default().stage(vk::ShaderStageFlags::COMPUTE).module(module).name(c"main");
                let info = [vk::ComputePipelineCreateInfo::default().stage(stage).layout(layout)];
                let pipeline = self.device.create_compute_pipelines(pipelines, &info, None).map_err(|(_, error)| format!("the graphics card refused shader {id}: {error:?}"))?[0];
                self.device.destroy_shader_module(module, None);
                self.built.insert(step.shader, Built { layout, set_layout, pipeline });
            }
            if let Ok(data) = self.device.get_pipeline_cache_data(pipelines) {
                // Without it the next opening compiles again, which is all that is lost.
                let _ = std::fs::write(cache, data);
            }
            self.device.destroy_pipeline_cache(pipelines, None);
            Ok(())
        }
    }

    unsafe fn build_sets(&mut self, null_descriptors: bool) -> Result<()> {
        unsafe {
            let count = self.plan.source.iter().chain(&self.plan.between).map(Vec::len).sum::<usize>() as u32;
            let sizes = [
                vk::DescriptorPoolSize { ty: vk::DescriptorType::UNIFORM_BUFFER, descriptor_count: count },
                vk::DescriptorPoolSize { ty: vk::DescriptorType::SAMPLER, descriptor_count: count * 2 },
                vk::DescriptorPoolSize { ty: vk::DescriptorType::SAMPLED_IMAGE, descriptor_count: count * 12 },
                vk::DescriptorPoolSize { ty: vk::DescriptorType::STORAGE_IMAGE, descriptor_count: count * 8 },
            ];
            self.descriptor_pool = self
                .device
                .create_descriptor_pool(&vk::DescriptorPoolCreateInfo::default().max_sets(count).pool_sizes(&sizes), None)
                .map_err(fail("descriptor pool"))?;
            let size = size_of::<plan::Constants>() as u64;
            let set_for = |step: &Step| -> Result<vk::DescriptorSet> {
                let layouts = [self.built[&step.shader].set_layout];
                let set = self
                    .device
                    .allocate_descriptor_sets(&vk::DescriptorSetAllocateInfo::default().descriptor_pool(self.descriptor_pool).set_layouts(&layouts))
                    .map_err(fail("descriptor set"))?[0];
                let write = |binding: u32, kind| vk::WriteDescriptorSet::default().dst_set(set).dst_binding(binding).descriptor_type(kind);
                if let Some(buffer) = step.buffer {
                    let info = [vk::DescriptorBufferInfo { buffer: self.constants[&(buffer as u8)].buffer, offset: 0, range: size }];
                    self.device.update_descriptor_sets(&[write(0, vk::DescriptorType::UNIFORM_BUFFER).buffer_info(&info)], &[]);
                }
                for (i, kind) in step.samplers.iter().enumerate() {
                    let sampler = self.samplers[match kind {
                        Sampler::Black => 0,
                        Sampler::White => 1,
                        Sampler::Clamp => 2,
                    }];
                    let info = [vk::DescriptorImageInfo { sampler, ..Default::default() }];
                    self.device.update_descriptor_sets(&[write(16 + i as u32, vk::DescriptorType::SAMPLER).image_info(&info)], &[]);
                }
                for (i, input) in step.inputs.iter().enumerate() {
                    let view = match input {
                        Some(index) => self.images[*index].view,
                        None if null_descriptors => vk::ImageView::null(),
                        None => self.empty.view,
                    };
                    let info = [vk::DescriptorImageInfo { sampler: vk::Sampler::null(), image_view: view, image_layout: vk::ImageLayout::GENERAL }];
                    self.device.update_descriptor_sets(&[write(32 + i as u32, vk::DescriptorType::SAMPLED_IMAGE).image_info(&info)], &[]);
                }
                for (i, &output) in step.outputs.iter().enumerate() {
                    let info = [vk::DescriptorImageInfo { sampler: vk::Sampler::null(), image_view: self.images[output].view, image_layout: vk::ImageLayout::GENERAL }];
                    self.device.update_descriptor_sets(&[write(48 + i as u32, vk::DescriptorType::STORAGE_IMAGE).image_info(&info)], &[]);
                }
                Ok(set)
            };
            let all = |turns: &[Vec<Step>]| turns.iter().map(|steps| steps.iter().map(&set_for).collect::<Result<Vec<_>>>()).collect::<Result<Vec<_>>>();
            let (source, between) = (all(&self.plan.source)?, all(&self.plan.between)?);
            (self.source_sets, self.between_sets) = (source, between);
            Ok(())
        }
    }

    unsafe fn begin(&self, command: vk::CommandBuffer) -> Result<()> {
        unsafe {
            self.device
                .begin_command_buffer(command, &vk::CommandBufferBeginInfo::default().flags(vk::CommandBufferUsageFlags::ONE_TIME_SUBMIT))
                .map_err(fail("record"))
        }
    }

    /// Everything before is finished and seen before anything after starts.
    unsafe fn barrier(&self, command: vk::CommandBuffer) {
        let barrier = [vk::MemoryBarrier::default()
            .src_access_mask(vk::AccessFlags::MEMORY_WRITE)
            .dst_access_mask(vk::AccessFlags::MEMORY_READ | vk::AccessFlags::MEMORY_WRITE)];
        unsafe {
            self.device.cmd_pipeline_barrier(command, vk::PipelineStageFlags::ALL_COMMANDS, vk::PipelineStageFlags::ALL_COMMANDS, vk::DependencyFlags::empty(), &barrier, &[], &[]);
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
            self.device.cmd_pipeline_barrier(command, vk::PipelineStageFlags::ALL_COMMANDS, vk::PipelineStageFlags::ALL_COMMANDS, vk::DependencyFlags::empty(), &[], &[], &barrier);
        }
    }

    unsafe fn steps(&self, command: vk::CommandBuffer, steps: &[Step], sets: &[vk::DescriptorSet]) {
        unsafe {
            for (step, &set) in steps.iter().zip(sets) {
                let built = &self.built[&step.shader];
                self.barrier(command);
                self.device.cmd_bind_pipeline(command, vk::PipelineBindPoint::COMPUTE, built.pipeline);
                self.device.cmd_bind_descriptor_sets(command, vk::PipelineBindPoint::COMPUTE, built.layout, 0, &[set], &[]);
                self.device.cmd_dispatch(command, step.groups.0, step.groups.1, 1);
            }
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
        unsafe { self.device.wait_for_fences(&[self.turns[turn].fence], true, 500_000_000).map_err(fail("the card stopped answering")) }
    }

    /// Takes in the source frame just drawn into input `slot`. `prime` starts afresh, standing the frame in for the two
    /// before it, which the network also looks at. Returns the frame's number.
    pub fn push(&mut self, slot: usize, prime: bool) -> Result<u64> {
        let egl = self.egl.ok_or("not attached")?;
        let mut descriptor = egl.fence();
        for _ in 0..if prime { 3 } else { 1 } {
            let number = self.pushes;
            let at = (number % RING as u64) as usize;
            let turn = (number % PERIOD) as usize;
            // SAFETY: the turn's buffers are used again only after its fence, waited for here.
            unsafe {
                let Turn { command, fence, semaphore, .. } = self.turns[at];
                self.device.wait_for_fences(&[fence], true, 1_000_000_000).map_err(fail("the card stopped answering"))?;
                let wait = match descriptor.take() {
                    Some(fd) => {
                        let import = vk::ImportSemaphoreFdInfoKHR::default()
                            .semaphore(semaphore)
                            .flags(vk::SemaphoreImportFlags::TEMPORARY)
                            .handle_type(vk::ExternalSemaphoreHandleTypeFlags::SYNC_FD)
                            .fd(fd);
                        // Vulkan owns the descriptor from here.
                        self.semaphore_fd.import_semaphore_fd(&import).map_err(fail("cannot wait for OpenGL"))?;
                        true
                    }
                    None => false,
                };
                self.begin(command)?;
                let input = self.inputs[slot].image;
                self.barrier(command);
                self.hand_over(command, input, (vk::QUEUE_FAMILY_FOREIGN_EXT, 0));
                let copy = [vk::ImageCopy::default()
                    .src_subresource(layers())
                    .dst_subresource(layers())
                    .extent(vk::Extent3D { width: self.width, height: self.height, depth: 1 })];
                let into = self.images[self.plan.inputs[turn % 2]].image;
                self.device.cmd_copy_image(command, input, vk::ImageLayout::GENERAL, into, vk::ImageLayout::GENERAL, &copy);
                let corner = |width: u32, height: u32| [vk::Offset3D::default(), vk::Offset3D { x: width as i32, y: height as i32, z: 1 }];
                let blit = [vk::ImageBlit::default()
                    .src_subresource(layers())
                    .src_offsets(corner(self.width, self.height))
                    .dst_subresource(layers())
                    .dst_offsets(corner(THUMB.0, THUMB.1))];
                self.device.cmd_blit_image(command, input, vk::ImageLayout::GENERAL, self.small.image, vk::ImageLayout::GENERAL, &blit, vk::Filter::LINEAR);
                self.hand_over(command, input, (0, vk::QUEUE_FAMILY_FOREIGN_EXT));
                self.barrier(command);
                let region = [vk::BufferImageCopy::default().image_subresource(layers()).image_extent(vk::Extent3D { width: THUMB.0, height: THUMB.1, depth: 1 })];
                self.device.cmd_copy_image_to_buffer(command, self.small.image, vk::ImageLayout::GENERAL, self.turns[at].thumb.buffer, &region);
                self.steps(command, &self.plan.source[turn], &self.source_sets[turn]);
                self.device.end_command_buffer(command).map_err(fail("record"))?;
                self.device.reset_fences(&[fence]).map_err(fail("fence"))?;
                let commands = [command];
                let waits = [semaphore];
                let stages = [vk::PipelineStageFlags::ALL_COMMANDS];
                let mut submit = vk::SubmitInfo::default().command_buffers(&commands);
                if wait {
                    submit = submit.wait_semaphores(&waits).wait_dst_stage_mask(&stages);
                }
                self.device.queue_submit(self.queue, &[submit], fence).map_err(fail("submit"))?;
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
            let ready = self.free.iter().position(|&slot| self.device.get_fence_status(self.outputs[slot].fence) == Ok(true));
            let Some(slot) = ready.and_then(|at| self.free.remove(at)) else { return Ok(None) };
            let turn = ((self.pushes - 1) % PERIOD) as usize;
            let Output { command, fence, .. } = self.outputs[slot];
            let target = self.outputs[slot].picture.image;
            self.begin(command)?;
            self.barrier(command);
            for buffer in [Buffer::Plain, Buffer::FirstGamma, Buffer::FirstDelta] {
                let constants = self.quality.constants(buffer, t);
                let bytes = std::slice::from_raw_parts((&raw const constants).cast::<u8>(), size_of::<plan::Constants>());
                self.device.cmd_update_buffer(command, self.constants[&(buffer as u8)].buffer, 0, bytes);
            }
            self.steps(command, &self.plan.between[turn], &self.between_sets[turn]);
            self.barrier(command);
            self.hand_over(command, target, (vk::QUEUE_FAMILY_FOREIGN_EXT, 0));
            let copy = [vk::ImageCopy::default()
                .src_subresource(layers())
                .dst_subresource(layers())
                .extent(vk::Extent3D { width: self.width, height: self.height, depth: 1 })];
            self.device.cmd_copy_image(command, self.images[self.plan.output].image, vk::ImageLayout::GENERAL, target, vk::ImageLayout::GENERAL, &copy);
            self.hand_over(command, target, (0, vk::QUEUE_FAMILY_FOREIGN_EXT));
            self.device.end_command_buffer(command).map_err(fail("record"))?;
            self.device.reset_fences(&[fence]).map_err(fail("fence"))?;
            let commands = [command];
            self.device.queue_submit(self.queue, &[vk::SubmitInfo::default().command_buffers(&commands)], fence).map_err(fail("submit"))?;
            Ok(Some(slot))
        }
    }

    pub fn ready(&self, slot: usize) -> bool {
        // SAFETY: the fence belongs to this engine.
        self.outputs.get(slot).is_some_and(|output| unsafe { self.device.get_fence_status(output.fence) } == Ok(true))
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
                (turn.number == number && self.device.get_fence_status(turn.fence) == Ok(true))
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
            let device = &self.device;
            let _ = device.device_wait_idle();
            for turn in &self.turns {
                device.destroy_fence(turn.fence, None);
                device.destroy_semaphore(turn.semaphore, None);
                device.destroy_buffer(turn.thumb.buffer, None);
                device.free_memory(turn.thumb.memory, None);
            }
            for output in &self.outputs {
                device.destroy_fence(output.fence, None);
            }
            for picture in self.inputs.iter().chain(self.outputs.iter().map(|output| &output.picture)) {
                device.destroy_image(picture.image, None);
                device.free_memory(picture.memory, None);
            }
            for image in self.images.iter().chain([&self.empty, &self.small]) {
                device.destroy_image_view(image.view, None);
                device.destroy_image(image.image, None);
                device.free_memory(image.memory, None);
            }
            for constant in self.constants.values() {
                device.destroy_buffer(constant.buffer, None);
                device.free_memory(constant.memory, None);
            }
            for built in self.built.values() {
                device.destroy_pipeline(built.pipeline, None);
                device.destroy_pipeline_layout(built.layout, None);
                device.destroy_descriptor_set_layout(built.set_layout, None);
            }
            for &sampler in &self.samplers {
                device.destroy_sampler(sampler, None);
            }
            device.destroy_descriptor_pool(self.descriptor_pool, None);
            device.destroy_command_pool(self.command_pool, None);
            device.destroy_device(None);
            self.instance.destroy_instance(None);
        }
    }
}

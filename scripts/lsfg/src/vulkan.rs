//! The Vulkan that the phone's engine and the bench share: a device, its memory, and the plan of `plan.rs` as compute
//! pipelines with a descriptor set for every step.

use std::collections::HashMap;
use std::ffi::{CStr, c_void};

use ash::vk;

use crate::plan::{self, Buffer, Format, Plan, Quality, Sampler, Step, shaders};

pub type Result<T> = std::result::Result<T, String>;

pub fn fail<E: std::fmt::Debug>(what: &'static str) -> impl Fn(E) -> String {
    move |error| format!("{what}: {error:?}")
}

pub fn whole() -> vk::ImageSubresourceRange {
    vk::ImageSubresourceRange::default().aspect_mask(vk::ImageAspectFlags::COLOR).level_count(1).layer_count(1)
}

pub fn layers() -> vk::ImageSubresourceLayers {
    vk::ImageSubresourceLayers::default().aspect_mask(vk::ImageAspectFlags::COLOR).layer_count(1)
}

/// # Safety
/// `physical` belongs to `instance`.
pub unsafe fn extensions(instance: &ash::Instance, physical: vk::PhysicalDevice) -> Result<Vec<vk::ExtensionProperties>> {
    unsafe { instance.enumerate_device_extension_properties(physical) }.map_err(fail("extensions"))
}

pub fn has(available: &[vk::ExtensionProperties], name: &CStr) -> bool {
    available.iter().any(|extension| extension.extension_name_as_c_str() == Ok(name))
}

/// A device with one queue of `family` and every feature the card has, and whether it takes null descriptors.
/// `core_13` asks for Vulkan 1.3's features too.
///
/// # Safety
/// `physical` belongs to `instance`, and `family` to `physical`.
pub unsafe fn open_device(instance: &ash::Instance, physical: vk::PhysicalDevice, family: u32, needed: &[&CStr], core_13: bool) -> Result<(ash::Device, bool)> {
    // SAFETY: the caller's promise; every structure chained outlives the calls.
    unsafe {
        let robust = has(&extensions(instance, physical)?, ash::ext::robustness2::NAME);
        let mut v11 = vk::PhysicalDeviceVulkan11Features::default();
        let mut v12 = vk::PhysicalDeviceVulkan12Features::default();
        let mut v13 = vk::PhysicalDeviceVulkan13Features::default();
        let mut nulls = vk::PhysicalDeviceRobustness2FeaturesEXT::default();
        let mut features = vk::PhysicalDeviceFeatures2::default().push_next(&mut v11).push_next(&mut v12);
        if core_13 {
            features = features.push_next(&mut v13);
        }
        if robust {
            features = features.push_next(&mut nulls);
        }
        instance.get_physical_device_features2(physical, &mut features);
        features.features.robust_buffer_access = vk::FALSE;
        let priority = [1.0];
        let queues = [vk::DeviceQueueCreateInfo::default().queue_family_index(family).queue_priorities(&priority)];
        let mut names: Vec<_> = needed.iter().map(|name| name.as_ptr()).collect();
        if robust {
            names.push(ash::ext::robustness2::NAME.as_ptr());
        }
        let info = vk::DeviceCreateInfo::default().queue_create_infos(&queues).enabled_extension_names(&names).push_next(&mut features);
        let device = instance.create_device(physical, &info, None).map_err(fail("device"))?;
        Ok((device, robust && nulls.null_descriptor == vk::TRUE))
    }
}

pub struct Image {
    pub image: vk::Image,
    pub memory: vk::DeviceMemory,
    pub view: vk::ImageView,
}

impl Default for Image {
    fn default() -> Self {
        Self { image: vk::Image::null(), memory: vk::DeviceMemory::null(), view: vk::ImageView::null() }
    }
}

pub struct HostBuffer {
    pub buffer: vk::Buffer,
    pub memory: vk::DeviceMemory,
    pub at: *mut c_void,
}

pub struct Gpu {
    pub device: ash::Device,
    pub memory: vk::PhysicalDeviceMemoryProperties,
}

impl Gpu {
    pub fn memory_type(&self, allowed: u32, wanted: vk::MemoryPropertyFlags) -> Result<u32> {
        (0..self.memory.memory_type_count)
            .find(|&i| allowed & (1 << i) != 0 && self.memory.memory_types[i as usize].property_flags.contains(wanted))
            .ok_or_else(|| "no suitable graphics memory".into())
    }

    pub unsafe fn image(&self, width: u32, height: u32, format: vk::Format) -> Result<Image> {
        // SAFETY: the info is complete, and each handle is made before it is used.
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

    /// A buffer the processor reads and writes, mapped. `preferred` is asked for where the card has it.
    pub unsafe fn host_buffer(&self, size: u64, usage: vk::BufferUsageFlags, preferred: vk::MemoryPropertyFlags) -> Result<HostBuffer> {
        // SAFETY: as in `image`.
        unsafe {
            let buffer = self.device.create_buffer(&vk::BufferCreateInfo::default().size(size).usage(usage), None).map_err(fail("buffer"))?;
            let needs = self.device.get_buffer_memory_requirements(buffer);
            let plain = vk::MemoryPropertyFlags::HOST_VISIBLE | vk::MemoryPropertyFlags::HOST_COHERENT;
            let kind = self.memory_type(needs.memory_type_bits, plain | preferred).or_else(|_| self.memory_type(needs.memory_type_bits, plain))?;
            let memory = self
                .device
                .allocate_memory(&vk::MemoryAllocateInfo::default().allocation_size(needs.size).memory_type_index(kind), None)
                .map_err(fail("buffer memory"))?;
            self.device.bind_buffer_memory(buffer, memory, 0).map_err(fail("bind buffer"))?;
            let at = self.device.map_memory(memory, 0, vk::WHOLE_SIZE, vk::MemoryMapFlags::empty()).map_err(fail("map"))?;
            Ok(HostBuffer { buffer, memory, at })
        }
    }

    /// Everything before is finished and seen before anything after starts.
    pub unsafe fn barrier(&self, command: vk::CommandBuffer) {
        let barrier = [vk::MemoryBarrier::default()
            .src_access_mask(vk::AccessFlags::MEMORY_WRITE)
            .dst_access_mask(vk::AccessFlags::MEMORY_READ | vk::AccessFlags::MEMORY_WRITE)];
        // SAFETY: `command` is recording.
        unsafe {
            self.device.cmd_pipeline_barrier(command, vk::PipelineStageFlags::ALL_COMMANDS, vk::PipelineStageFlags::ALL_COMMANDS, vk::DependencyFlags::empty(), &barrier, &[], &[]);
        }
    }

    pub unsafe fn destroy_image(&self, image: &Image) {
        // SAFETY: the caller has waited for the card; null handles are ignored.
        unsafe {
            self.device.destroy_image_view(image.view, None);
            self.device.destroy_image(image.image, None);
            self.device.free_memory(image.memory, None);
        }
    }

    pub unsafe fn destroy_buffer(&self, buffer: &HostBuffer) {
        // SAFETY: as in `destroy_image`.
        unsafe {
            self.device.destroy_buffer(buffer.buffer, None);
            self.device.free_memory(buffer.memory, None);
        }
    }
}

struct Built {
    layout: vk::PipelineLayout,
    set_layout: vk::DescriptorSetLayout,
    pipeline: vk::Pipeline,
}

/// What the plan needs on the card: its textures, samplers, constant buffers and pipelines, and a set for every step.
pub struct Network {
    pub plan: Plan,
    pub images: Vec<Image>,
    /// Read where a step has no input, on a card that can't bind nothing.
    empty: Image,
    pub constants: HashMap<u8, HostBuffer>,
    samplers: Vec<vk::Sampler>,
    built: HashMap<usize, Built>,
    pool: vk::DescriptorPool,
    source: Vec<Vec<vk::DescriptorSet>>,
    between: Vec<Vec<vk::DescriptorSet>>,
}

impl Network {
    pub fn new(plan: Plan) -> Self {
        Self {
            plan,
            images: Vec::new(),
            empty: Image::default(),
            constants: HashMap::new(),
            samplers: Vec::new(),
            built: HashMap::new(),
            pool: vk::DescriptorPool::null(),
            source: Vec::new(),
            between: Vec::new(),
        }
    }

    /// `code` is the SPIR-V of a shader by its resource id. What is made goes into `self` as it goes, so that
    /// [`Network::destroy`] frees it even if a later step fails.
    pub unsafe fn build(&mut self, gpu: &Gpu, quality: Quality, null_descriptors: bool, cache: vk::PipelineCache, code: &dyn Fn(u32) -> Result<Vec<u32>>) -> Result<()> {
        // SAFETY: every handle is made here and used only while the device lives.
        unsafe {
            // In `Sampler`'s order.
            for (mode, border) in [
                (vk::SamplerAddressMode::CLAMP_TO_BORDER, vk::BorderColor::FLOAT_TRANSPARENT_BLACK),
                (vk::SamplerAddressMode::CLAMP_TO_BORDER, vk::BorderColor::FLOAT_OPAQUE_WHITE),
                (vk::SamplerAddressMode::CLAMP_TO_EDGE, vk::BorderColor::FLOAT_TRANSPARENT_BLACK),
            ] {
                let info = vk::SamplerCreateInfo::default()
                    .mag_filter(vk::Filter::LINEAR)
                    .min_filter(vk::Filter::LINEAR)
                    .mipmap_mode(vk::SamplerMipmapMode::LINEAR)
                    .address_mode_u(mode)
                    .address_mode_v(mode)
                    .address_mode_w(mode)
                    .max_lod(vk::LOD_CLAMP_NONE)
                    .border_color(border);
                self.samplers.push(gpu.device.create_sampler(&info, None).map_err(fail("sampler"))?);
            }
            for texture in &self.plan.textures {
                let format = match texture.format {
                    Format::Rgba8 => vk::Format::R8G8B8A8_UNORM,
                    Format::R8 => vk::Format::R8_UNORM,
                    Format::Rgba16F => vk::Format::R16G16B16A16_SFLOAT,
                    Format::R16F => vk::Format::R16_SFLOAT,
                    Format::Rg16F => vk::Format::R16G16_SFLOAT,
                };
                self.images.push(gpu.image(texture.width, texture.height, format)?);
            }
            self.empty = gpu.image(1, 1, vk::Format::R8G8B8A8_UNORM)?;
            let size = size_of::<plan::Constants>() as u64;
            for buffer in [Buffer::Still, Buffer::Middle, Buffer::Plain, Buffer::FirstGamma, Buffer::FirstDelta] {
                let usage = vk::BufferUsageFlags::UNIFORM_BUFFER | vk::BufferUsageFlags::TRANSFER_DST;
                let made = gpu.host_buffer(size, usage, vk::MemoryPropertyFlags::empty())?;
                std::ptr::write_unaligned(made.at.cast(), quality.constants(buffer, 0.5));
                self.constants.insert(buffer as u8, made);
            }
            self.build_pipelines(gpu, quality, cache, code)?;
            self.build_sets(gpu, null_descriptors)
        }
    }

    /// One pipeline per shader, with the bindings the translator gives them.
    unsafe fn build_pipelines(&mut self, gpu: &Gpu, quality: Quality, cache: vk::PipelineCache, code: &dyn Fn(u32) -> Result<Vec<u32>>) -> Result<()> {
        // SAFETY: as in `build`.
        unsafe {
            let device = &gpu.device;
            let ids: Vec<u32> = shaders(quality.version, quality.performance).into_iter().map(|(id, _)| id).collect();
            for step in self.plan.source.iter().chain(&self.plan.between).flatten() {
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
                let set_layout = device
                    .create_descriptor_set_layout(&vk::DescriptorSetLayoutCreateInfo::default().bindings(&bindings), None)
                    .map_err(fail("set layout"))?;
                let set_layouts = [set_layout];
                let layout = device
                    .create_pipeline_layout(&vk::PipelineLayoutCreateInfo::default().set_layouts(&set_layouts), None)
                    .map_err(fail("pipeline layout"))?;
                let id = ids[step.shader];
                let module = device.create_shader_module(&vk::ShaderModuleCreateInfo::default().code(&code(id)?), None).map_err(fail("shader"))?;
                let stage = vk::PipelineShaderStageCreateInfo::default().stage(vk::ShaderStageFlags::COMPUTE).module(module).name(c"main");
                let info = [vk::ComputePipelineCreateInfo::default().stage(stage).layout(layout)];
                let made = device.create_compute_pipelines(cache, &info, None);
                device.destroy_shader_module(module, None);
                let pipeline = made.map_err(|(_, error)| format!("the graphics card refused shader {id}: {error:?}"))?[0];
                self.built.insert(step.shader, Built { layout, set_layout, pipeline });
            }
            Ok(())
        }
    }

    unsafe fn build_sets(&mut self, gpu: &Gpu, null_descriptors: bool) -> Result<()> {
        // SAFETY: as in `build`.
        unsafe {
            let device = &gpu.device;
            let steps = || self.plan.source.iter().chain(&self.plan.between).flatten();
            let count = steps().count() as u32;
            let room = |ty, needs: fn(&Step) -> usize| vk::DescriptorPoolSize { ty, descriptor_count: steps().map(needs).sum::<usize>() as u32 };
            let sizes = [
                room(vk::DescriptorType::UNIFORM_BUFFER, |step| usize::from(step.buffer.is_some())),
                room(vk::DescriptorType::SAMPLER, |step| step.samplers.len()),
                room(vk::DescriptorType::SAMPLED_IMAGE, |step| step.inputs.len()),
                room(vk::DescriptorType::STORAGE_IMAGE, |step| step.outputs.len()),
            ];
            self.pool = device
                .create_descriptor_pool(&vk::DescriptorPoolCreateInfo::default().max_sets(count).pool_sizes(&sizes), None)
                .map_err(fail("descriptor pool"))?;
            let size = size_of::<plan::Constants>() as u64;
            let set_for = |step: &Step| -> Result<vk::DescriptorSet> {
                let layouts = [self.built[&step.shader].set_layout];
                let set = device
                    .allocate_descriptor_sets(&vk::DescriptorSetAllocateInfo::default().descriptor_pool(self.pool).set_layouts(&layouts))
                    .map_err(fail("descriptor set"))?[0];
                let write = |binding: u32, kind| vk::WriteDescriptorSet::default().dst_set(set).dst_binding(binding).descriptor_type(kind);
                let image = |binding: u32, kind, sampler, image_view| {
                    let info = [vk::DescriptorImageInfo { sampler, image_view, image_layout: vk::ImageLayout::GENERAL }];
                    device.update_descriptor_sets(&[write(binding, kind).image_info(&info)], &[]);
                };
                if let Some(buffer) = step.buffer {
                    let info = [vk::DescriptorBufferInfo { buffer: self.constants[&(buffer as u8)].buffer, offset: 0, range: size }];
                    device.update_descriptor_sets(&[write(0, vk::DescriptorType::UNIFORM_BUFFER).buffer_info(&info)], &[]);
                }
                for (i, kind) in step.samplers.iter().enumerate() {
                    let sampler = self.samplers[match kind {
                        Sampler::Black => 0,
                        Sampler::White => 1,
                        Sampler::Clamp => 2,
                    }];
                    image(16 + i as u32, vk::DescriptorType::SAMPLER, sampler, vk::ImageView::null());
                }
                for (i, input) in step.inputs.iter().enumerate() {
                    let view = match input {
                        Some(index) => self.images[*index].view,
                        None if null_descriptors => vk::ImageView::null(),
                        None => self.empty.view,
                    };
                    image(32 + i as u32, vk::DescriptorType::SAMPLED_IMAGE, vk::Sampler::null(), view);
                }
                for (i, &output) in step.outputs.iter().enumerate() {
                    image(48 + i as u32, vk::DescriptorType::STORAGE_IMAGE, vk::Sampler::null(), self.images[output].view);
                }
                Ok(set)
            };
            let all = |turns: &[Vec<Step>]| turns.iter().map(|steps| steps.iter().map(&set_for).collect::<Result<Vec<_>>>()).collect::<Result<Vec<_>>>();
            let (source, between) = (all(&self.plan.source)?, all(&self.plan.between)?);
            (self.source, self.between) = (source, between);
            Ok(())
        }
    }

    /// The images the plan keeps in the general layout, black before the first dispatch.
    pub fn all_images(&self) -> impl Iterator<Item = vk::Image> {
        self.images.iter().chain([&self.empty]).map(|image| image.image)
    }

    /// Records the blacking out of what carries over from frame to frame, for after a first frame.
    pub unsafe fn record_clear_state(&self, gpu: &Gpu, command: vk::CommandBuffer) {
        for &index in &self.plan.state {
            // SAFETY: `command` is recording, and every image is in the general layout.
            unsafe {
                gpu.barrier(command);
                gpu.device.cmd_clear_color_image(command, self.images[index].image, vk::ImageLayout::GENERAL, &vk::ClearColorValue::default(), &[whole()]);
            }
        }
    }

    /// Records what runs for source frame `turn` (mod the plan's period).
    pub unsafe fn record_source(&self, gpu: &Gpu, command: vk::CommandBuffer, turn: usize) {
        // SAFETY: `command` is recording, and `build` made a set for every step.
        unsafe { self.record(gpu, command, &self.plan.source[turn], &self.source[turn]) }
    }

    /// Records the drawing of a frame after source frame `turn`.
    pub unsafe fn record_between(&self, gpu: &Gpu, command: vk::CommandBuffer, turn: usize) {
        // SAFETY: as in `record_source`.
        unsafe { self.record(gpu, command, &self.plan.between[turn], &self.between[turn]) }
    }

    unsafe fn record(&self, gpu: &Gpu, command: vk::CommandBuffer, steps: &[Step], sets: &[vk::DescriptorSet]) {
        // SAFETY: as in `record_source`.
        unsafe {
            for (step, &set) in steps.iter().zip(sets) {
                let built = &self.built[&step.shader];
                gpu.barrier(command);
                gpu.device.cmd_bind_pipeline(command, vk::PipelineBindPoint::COMPUTE, built.pipeline);
                gpu.device.cmd_bind_descriptor_sets(command, vk::PipelineBindPoint::COMPUTE, built.layout, 0, &[set], &[]);
                gpu.device.cmd_dispatch(command, step.groups.0, step.groups.1, 1);
            }
        }
    }

    pub unsafe fn destroy(&self, gpu: &Gpu) {
        // SAFETY: the caller has waited for the card, and nothing made here is used again.
        unsafe {
            for image in self.images.iter().chain([&self.empty]) {
                gpu.destroy_image(image);
            }
            for constant in self.constants.values() {
                gpu.destroy_buffer(constant);
            }
            for built in self.built.values() {
                gpu.device.destroy_pipeline(built.pipeline, None);
                gpu.device.destroy_pipeline_layout(built.layout, None);
                gpu.device.destroy_descriptor_set_layout(built.set_layout, None);
            }
            for &sampler in &self.samplers {
                gpu.device.destroy_sampler(sampler, None);
            }
            gpu.device.destroy_descriptor_pool(self.pool, None);
        }
    }
}

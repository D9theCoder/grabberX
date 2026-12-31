//! The Vulkan that the phone's engine and the bench share: a card's memory, the shaders as compute pipelines, and the
//! plan of `plan.rs` as textures and descriptor sets. The pipelines belong to no size and no flow scale, so every tier
//! uses the same ones.

use std::collections::{BTreeMap, HashMap};
use std::ffi::c_void;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use ash::vk;

pub use crate::probe::{Result, fail};

use crate::plan::{self, Buffer, Format, Plan, Quality, Sampler, Step, shaders};
use crate::probe::{self, Card};
use crate::schedule::{Barrier, Use, Wave, waves};

/// Memory blocks stay below this, which every card allows. Drivers may allow only 4096 of them.
const BLOCK: u64 = 256 << 20;
/// How far apart each kind of constants lies in their one buffer: no card asks for more.
const CONSTANTS_APART: u64 = 256;
const CONSTANTS_SIZE: u64 = size_of::<plan::Constants>() as u64;
const BUFFERS: [Buffer; 5] = [Buffer::Still, Buffer::Middle, Buffer::Plain, Buffer::FirstGamma, Buffer::FirstDelta];
/// The constants that say where the drawn frame lies.
const TIMED: [Buffer; 3] = [Buffer::Plain, Buffer::FirstGamma, Buffer::FirstDelta];

/// The only two stages LSFG's work runs in.
pub const WORK: vk::PipelineStageFlags = vk::PipelineStageFlags::from_raw(vk::PipelineStageFlags::COMPUTE_SHADER.as_raw() | vk::PipelineStageFlags::TRANSFER.as_raw());

pub fn whole() -> vk::ImageSubresourceRange {
    vk::ImageSubresourceRange::default().aspect_mask(vk::ImageAspectFlags::COLOR).level_count(1).layer_count(1)
}

pub fn layers() -> vk::ImageSubresourceLayers {
    vk::ImageSubresourceLayers::default().aspect_mask(vk::ImageAspectFlags::COLOR).layer_count(1)
}

/// A change of what is done with an image, which stays in the general layout.
pub fn change(image: vk::Image, from: vk::AccessFlags, to: vk::AccessFlags) -> vk::ImageMemoryBarrier<'static> {
    vk::ImageMemoryBarrier::default()
        .image(image)
        .old_layout(vk::ImageLayout::GENERAL)
        .new_layout(vk::ImageLayout::GENERAL)
        .src_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
        .dst_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
        .src_access_mask(from)
        .dst_access_mask(to)
        .subresource_range(whole())
}

#[derive(Default, Clone, Copy)]
pub struct Image {
    pub image: vk::Image,
    pub view: vk::ImageView,
}

pub struct HostBuffer {
    pub buffer: vk::Buffer,
    pub memory: vk::DeviceMemory,
    pub at: *mut c_void,
}

impl Default for HostBuffer {
    fn default() -> Self {
        Self { buffer: vk::Buffer::null(), memory: vk::DeviceMemory::null(), at: std::ptr::null_mut() }
    }
}

/// Images and the memory they share.
#[derive(Default)]
pub struct Images {
    pub list: Vec<Image>,
    blocks: Vec<vk::DeviceMemory>,
}

pub struct Gpu {
    pub device: ash::Device,
    pub memory: vk::PhysicalDeviceMemoryProperties,
    pub null_descriptors: bool,
    version: u32,
    formats: Vec<(Format, vk::Format)>,
}

impl Gpu {
    /// Fails if the card can't use one of the formats the plans need.
    ///
    /// # Safety
    /// `card` was opened from `physical` of `instance`.
    pub unsafe fn new(instance: &ash::Instance, physical: vk::PhysicalDevice, card: Card) -> Result<Self> {
        // SAFETY: the caller's promise.
        unsafe {
            let features = |format| probe::format_features(instance, physical, card.version, format);
            let formats = [Format::Rgba8, Format::R8, Format::Rgba16F, Format::R16F, Format::Rg16F];
            let found = formats.into_iter().map(|format| Ok((format, probe::usable(format, features)?))).collect::<Result<_>>();
            match found {
                Ok(formats) => Ok(Self {
                    memory: instance.get_physical_device_memory_properties(physical),
                    null_descriptors: card.null_descriptors,
                    version: card.version,
                    device: card.device,
                    formats,
                }),
                Err(error) => {
                    card.device.destroy_device(None);
                    Err(error)
                }
            }
        }
    }

    fn format(&self, wanted: Format) -> vk::Format {
        self.formats.iter().find(|(format, _)| *format == wanted).map_or(vk::Format::UNDEFINED, |&(_, format)| format)
    }

    pub fn memory_type(&self, allowed: u32, wanted: vk::MemoryPropertyFlags) -> Result<u32> {
        (0..self.memory.memory_type_count)
            .find(|&i| allowed & (1 << i) != 0 && self.memory.memory_types[i as usize].property_flags.contains(wanted))
            .ok_or_else(|| "no suitable graphics memory".into())
    }

    /// Adds images to `images`, packed into few blocks of memory.
    pub unsafe fn add_images(&self, images: &mut Images, wanted: impl IntoIterator<Item = plan::Texture>) -> Result<()> {
        // SAFETY: each info is complete, each handle is made before it is used, and no two images overlap in a block.
        unsafe {
            struct Block {
                kind: u32,
                size: u64,
                images: Vec<(vk::Image, u64)>,
            }
            let first = images.list.len();
            let (mut blocks, mut formats): (Vec<Block>, Vec<vk::Format>) = (Vec::new(), Vec::new());
            for texture in wanted {
                let format = self.format(texture.format);
                let info = vk::ImageCreateInfo::default()
                    .image_type(vk::ImageType::TYPE_2D)
                    .format(format)
                    .extent(vk::Extent3D { width: texture.width, height: texture.height, depth: 1 })
                    .mip_levels(1)
                    .array_layers(1)
                    .samples(vk::SampleCountFlags::TYPE_1)
                    .usage(vk::ImageUsageFlags::STORAGE | vk::ImageUsageFlags::SAMPLED | vk::ImageUsageFlags::TRANSFER_SRC | vk::ImageUsageFlags::TRANSFER_DST);
                let image = self.device.create_image(&info, None).map_err(fail("image"))?;
                images.list.push(Image { image, view: vk::ImageView::null() });
                formats.push(format);
                let needs = self.device.get_image_memory_requirements(image);
                let kind = self.memory_type(needs.memory_type_bits, vk::MemoryPropertyFlags::DEVICE_LOCAL)?;
                let open = blocks.iter().rposition(|block| block.kind == kind && block.size + needs.alignment + needs.size <= BLOCK);
                let at = open.unwrap_or_else(|| {
                    blocks.push(Block { kind, size: 0, images: Vec::new() });
                    blocks.len() - 1
                });
                let offset = blocks[at].size.next_multiple_of(needs.alignment);
                blocks[at].images.push((image, offset));
                blocks[at].size = offset + needs.size;
            }
            for block in blocks {
                let info = vk::MemoryAllocateInfo::default().allocation_size(block.size).memory_type_index(block.kind);
                let memory = self.device.allocate_memory(&info, None).map_err(fail("image memory"))?;
                images.blocks.push(memory);
                for (image, offset) in block.images {
                    self.device.bind_image_memory(image, memory, offset).map_err(fail("bind image"))?;
                }
            }
            for (made, format) in images.list[first..].iter_mut().zip(formats) {
                made.view = self.view(made.image, format)?;
            }
            Ok(())
        }
    }

    pub unsafe fn view(&self, image: vk::Image, format: vk::Format) -> Result<vk::ImageView> {
        let info = vk::ImageViewCreateInfo::default().image(image).view_type(vk::ImageViewType::TYPE_2D).format(format).subresource_range(whole());
        // SAFETY: the image is live and has its memory.
        unsafe { self.device.create_image_view(&info, None) }.map_err(fail("image view"))
    }

    /// A buffer the processor reads and writes, mapped. `preferred` is asked for where the card has it.
    pub unsafe fn host_buffer(&self, size: u64, usage: vk::BufferUsageFlags, preferred: vk::MemoryPropertyFlags) -> Result<HostBuffer> {
        // SAFETY: as in `add_images`.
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

    /// Everything LSFG did before is over and seen before anything it does next starts.
    pub unsafe fn settle(&self, command: vk::CommandBuffer) {
        let barrier = [vk::MemoryBarrier::default().src_access_mask(vk::AccessFlags::SHADER_WRITE | vk::AccessFlags::TRANSFER_WRITE).dst_access_mask(
            vk::AccessFlags::SHADER_READ
                | vk::AccessFlags::SHADER_WRITE
                | vk::AccessFlags::UNIFORM_READ
                | vk::AccessFlags::TRANSFER_READ
                | vk::AccessFlags::TRANSFER_WRITE,
        )];
        // SAFETY: `command` is recording.
        unsafe { self.device.cmd_pipeline_barrier(command, WORK, WORK, vk::DependencyFlags::empty(), &barrier, &[], &[]) };
    }

    /// Makes the first of `stages` wait for the second only as far as `images` go.
    pub unsafe fn change(&self, command: vk::CommandBuffer, stages: (vk::PipelineStageFlags, vk::PipelineStageFlags), images: &[vk::ImageMemoryBarrier]) {
        // SAFETY: `command` is recording.
        unsafe { self.device.cmd_pipeline_barrier(command, stages.0, stages.1, vk::DependencyFlags::empty(), &[], &[], images) };
    }

    /// Records putting `images` into the general layout they keep, black.
    pub unsafe fn record_black(&self, command: vk::CommandBuffer, images: &[vk::Image]) {
        // SAFETY: `command` is recording, and nothing uses the images yet.
        unsafe {
            let barriers: Vec<_> =
                images.iter().map(|&image| change(image, vk::AccessFlags::empty(), vk::AccessFlags::TRANSFER_WRITE).old_layout(vk::ImageLayout::UNDEFINED)).collect();
            self.change(command, (vk::PipelineStageFlags::TOP_OF_PIPE, vk::PipelineStageFlags::TRANSFER), &barriers);
            for &image in images {
                self.device.cmd_clear_color_image(command, image, vk::ImageLayout::GENERAL, &vk::ClearColorValue::default(), &[whole()]);
            }
        }
    }

    pub unsafe fn destroy_images(&self, images: &Images) {
        // SAFETY: the caller has waited for the card; null handles are ignored.
        unsafe {
            for image in &images.list {
                self.device.destroy_image_view(image.view, None);
                self.device.destroy_image(image.image, None);
            }
            for &memory in &images.blocks {
                self.device.free_memory(memory, None);
            }
        }
    }

    pub unsafe fn destroy_buffer(&self, buffer: &HostBuffer) {
        // SAFETY: as in `destroy_images`.
        unsafe {
            self.device.destroy_buffer(buffer.buffer, None);
            self.device.free_memory(buffer.memory, None);
        }
    }
}

/// How many of each kind of thing a shader binds. The same in every plan.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Shape {
    buffers: usize,
    samplers: usize,
    inputs: usize,
    outputs: usize,
}

impl Shape {
    fn of(step: &Step) -> Self {
        Self { buffers: usize::from(step.buffer.is_some()), samplers: step.samplers.len(), inputs: step.inputs.len(), outputs: step.outputs.len() }
    }

    /// Each kind, with the first binding the translator gives it and how many there are.
    fn kinds(self) -> [(vk::DescriptorType, u32, usize); 4] {
        [
            (vk::DescriptorType::UNIFORM_BUFFER, 0, self.buffers),
            (vk::DescriptorType::SAMPLER, 16, self.samplers),
            (vk::DescriptorType::SAMPLED_IMAGE, 32, self.inputs),
            (vk::DescriptorType::STORAGE_IMAGE, 48, self.outputs),
        ]
    }
}

/// The resource ids of the shaders `plan` runs, with what each binds.
fn shapes(plan: &Plan, quality: Quality) -> impl Iterator<Item = (u32, Shape)> {
    let ids = shaders(quality.version, quality.performance);
    plan.source.iter().chain(&plan.between).flatten().map(move |step| (ids[step.shader].0, Shape::of(step)))
}

#[derive(Default)]
struct Built {
    layout: vk::PipelineLayout,
    set_layout: vk::DescriptorSetLayout,
    pipeline: vk::Pipeline,
}

/// The shaders as pipelines, and what they need whatever they work on.
#[derive(Default)]
pub struct Kernels {
    built: HashMap<u32, Built>,
    samplers: Vec<vk::Sampler>,
    /// Read where a step has no input, on a card that can't bind nothing.
    empty: Images,
}

impl Kernels {
    /// Builds what `plans` need. `code` is the SPIR-V of a shader by its resource id. What is made goes into `self` as it
    /// goes, so that [`Kernels::destroy`] frees it even if a later step fails.
    pub unsafe fn build(&mut self, gpu: &Gpu, plans: &[(&Plan, Quality)], cache: vk::PipelineCache, code: &(dyn Fn(u32) -> Result<Vec<u32>> + Sync)) -> Result<()> {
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
            gpu.add_images(&mut self.empty, [plan::Texture { width: 1, height: 1, format: Format::Rgba8 }])?;

            let wanted: BTreeMap<u32, Shape> = plans.iter().flat_map(|&(plan, quality)| shapes(plan, quality)).collect();
            for (&id, shape) in &wanted {
                self.built.insert(id, Self::layouts(gpu, *shape)?);
            }
            // Compiling is nearly all of the first opening, and the shaders don't depend on each other.
            let list: Vec<(u32, vk::PipelineLayout)> = self.built.iter().map(|(&id, built)| (id, built.layout)).collect();
            let (next, made) = (AtomicUsize::new(0), Mutex::new(Vec::new()));
            let threads = std::thread::available_parallelism().map_or(1, |count| count.get() / 2).clamp(1, 4);
            std::thread::scope(|scope| {
                for _ in 0..threads {
                    scope.spawn(|| {
                        while let Some(&(id, layout)) = list.get(next.fetch_add(1, Ordering::Relaxed)) {
                            let pipeline = Self::pipeline(gpu, id, layout, cache, code);
                            let failed = pipeline.is_err();
                            made.lock().unwrap_or_else(|broken| broken.into_inner()).push((id, pipeline));
                            if failed {
                                next.store(list.len(), Ordering::Relaxed);
                            }
                        }
                    });
                }
            });
            let mut failure = Ok(());
            for (id, pipeline) in made.into_inner().unwrap_or_else(|broken| broken.into_inner()) {
                match pipeline {
                    Ok(pipeline) => self.built.entry(id).or_default().pipeline = pipeline,
                    Err(error) => failure = Err(error),
                }
            }
            failure
        }
    }

    unsafe fn layouts(gpu: &Gpu, shape: Shape) -> Result<Built> {
        // SAFETY: as in `build`.
        unsafe {
            let binding = |binding: u32, kind| {
                vk::DescriptorSetLayoutBinding::default().binding(binding).descriptor_type(kind).descriptor_count(1).stage_flags(vk::ShaderStageFlags::COMPUTE)
            };
            let bindings: Vec<_> = shape.kinds().into_iter().flat_map(|(kind, first, count)| (0..count as u32).map(move |i| binding(first + i, kind))).collect();
            let info = vk::DescriptorSetLayoutCreateInfo::default().bindings(&bindings);
            let set_layout = gpu.device.create_descriptor_set_layout(&info, None).map_err(fail("set layout"))?;
            let set_layouts = [set_layout];
            let layout = gpu.device.create_pipeline_layout(&vk::PipelineLayoutCreateInfo::default().set_layouts(&set_layouts), None).map_err(|error| {
                gpu.device.destroy_descriptor_set_layout(set_layout, None);
                fail("pipeline layout")(error)
            })?;
            Ok(Built { layout, set_layout, pipeline: vk::Pipeline::null() })
        }
    }

    unsafe fn pipeline(gpu: &Gpu, id: u32, layout: vk::PipelineLayout, cache: vk::PipelineCache, code: &dyn Fn(u32) -> Result<Vec<u32>>) -> Result<vk::Pipeline> {
        // SAFETY: as in `build`; a pipeline cache may be used from several threads.
        unsafe {
            let mut code = code(id)?;
            // The translator writes SPIR-V 1.6, of which it uses nothing 1.5 lacks, and Vulkan 1.2 takes at most that.
            if gpu.version < vk::API_VERSION_1_3
                && let Some(version) = code.get_mut(1)
            {
                *version = (*version).min(0x0001_0500);
            }
            let module = gpu.device.create_shader_module(&vk::ShaderModuleCreateInfo::default().code(&code), None).map_err(fail("shader"))?;
            let stage = vk::PipelineShaderStageCreateInfo::default().stage(vk::ShaderStageFlags::COMPUTE).module(module).name(c"main");
            let made = gpu.device.create_compute_pipelines(cache, &[vk::ComputePipelineCreateInfo::default().stage(stage).layout(layout)], None);
            gpu.device.destroy_shader_module(module, None);
            Ok(made.map_err(|(_, error)| format!("the graphics card refused shader {id}: {error:?}"))?[0])
        }
    }

    /// The images here that must be black before the first dispatch.
    pub fn images(&self) -> impl Iterator<Item = vk::Image> {
        self.empty.list.iter().map(|image| image.image)
    }

    pub unsafe fn destroy(&self, gpu: &Gpu) {
        // SAFETY: the caller has waited for the card, and nothing made here is used again.
        unsafe {
            for built in self.built.values() {
                gpu.device.destroy_pipeline(built.pipeline, None);
                gpu.device.destroy_pipeline_layout(built.layout, None);
                gpu.device.destroy_descriptor_set_layout(built.set_layout, None);
            }
            for &sampler in &self.samplers {
                gpu.device.destroy_sampler(sampler, None);
            }
            gpu.destroy_images(&self.empty);
        }
    }
}

/// The pictures a drawn frame lies between, and the output it goes into.
#[derive(Clone, Copy)]
pub struct Between {
    pub previous: vk::ImageView,
    pub newest: vk::ImageView,
    pub output: usize,
}

/// One plan on the card: its textures and constants, and a descriptor set for every step.
///
/// The source frames and the drawn ones are the caller's own pictures if it gave some, and are then bound in place of
/// the plan's. One step reads a new source frame and one draws, whatever the turn, so each has one set per picture.
pub struct Network {
    pub plan: Plan,
    pub quality: Quality,
    /// The shader of each of the plan's, by resource id.
    ids: Vec<u32>,
    source_waves: Vec<Vec<Wave>>,
    between_waves: Vec<Vec<Wave>>,
    /// Null handles in the place of the plan's inputs and output when the caller's pictures stand in for them.
    pub images: Vec<Image>,
    own: Images,
    constants: HostBuffer,
    pool: vk::DescriptorPool,
    source: Vec<Vec<vk::DescriptorSet>>,
    between: Vec<Vec<vk::DescriptorSet>>,
    /// Per shared input the set that reads it, and per shared output the one that draws into it.
    reading: Vec<vk::DescriptorSet>,
    drawing: Vec<vk::DescriptorSet>,
}

impl Network {
    pub fn new(plan: Plan, quality: Quality) -> Self {
        let all = |turns: &[Vec<Step>]| turns.iter().map(|steps| waves(steps)).collect();
        Self {
            source_waves: all(&plan.source),
            between_waves: all(&plan.between),
            ids: shaders(quality.version, quality.performance).into_iter().map(|(id, _)| id).collect(),
            plan,
            quality,
            images: Vec::new(),
            own: Images::default(),
            constants: HostBuffer::default(),
            pool: vk::DescriptorPool::null(),
            source: Vec::new(),
            between: Vec::new(),
            reading: Vec::new(),
            drawing: Vec::new(),
        }
    }

    fn is_shared(&self, texture: usize) -> bool {
        self.plan.inputs.contains(&texture) || self.plan.output == texture
    }

    fn touches_shared(&self, step: &Step) -> bool {
        step.inputs.iter().flatten().chain(&step.outputs).any(|&texture| self.is_shared(texture))
    }

    /// `shared` holds views of the caller's inputs and outputs, if it has any. What is made goes into `self` as it goes,
    /// so that [`Network::destroy`] frees it even if a later step fails.
    pub unsafe fn build(&mut self, gpu: &Gpu, kernels: &Kernels, shared: Option<(&[vk::ImageView], &[vk::ImageView])>) -> Result<()> {
        // SAFETY: every handle is made here and used only while the device lives.
        unsafe {
            let kept = |texture: &usize| shared.is_none() || !self.is_shared(*texture);
            let places: Vec<usize> = (0..self.plan.textures.len()).filter(kept).collect();
            gpu.add_images(&mut self.own, places.iter().map(|&place| self.plan.textures[place]))?;
            self.images = vec![Image::default(); self.plan.textures.len()];
            for (&place, &image) in places.iter().zip(&self.own.list) {
                self.images[place] = image;
            }
            let usage = vk::BufferUsageFlags::UNIFORM_BUFFER | vk::BufferUsageFlags::TRANSFER_DST;
            self.constants = gpu.host_buffer(CONSTANTS_APART * BUFFERS.len() as u64, usage, vk::MemoryPropertyFlags::empty())?;
            self.write_constants(&BUFFERS, 0.5);
            self.build_sets(gpu, kernels, shared)
        }
    }

    unsafe fn build_sets(&mut self, gpu: &Gpu, kernels: &Kernels, shared: Option<(&[vk::ImageView], &[vk::ImageView])>) -> Result<()> {
        // SAFETY: as in `build`.
        unsafe {
            // How many sets each step needs. One that touches the caller's pictures is the same at every turn.
            let mut needed: Vec<(&Step, usize)> = Vec::new();
            for (turns, pictures) in [(&self.plan.source, shared.map(|shared| shared.0)), (&self.plan.between, shared.map(|shared| shared.1))] {
                for (turn, step) in turns.iter().enumerate().flat_map(|(turn, steps)| steps.iter().map(move |step| (turn, step))) {
                    needed.push((
                        step,
                        match pictures {
                            Some(pictures) if self.touches_shared(step) => {
                                if turn == 0 {
                                    pictures.len()
                                } else {
                                    0
                                }
                            }
                            _ => 1,
                        },
                    ));
                }
            }
            let mut sizes = [vk::DescriptorPoolSize::default(); 4];
            for (step, sets) in &needed {
                for (size, (kind, _, count)) in sizes.iter_mut().zip(Shape::of(step).kinds()) {
                    *size = size.ty(kind).descriptor_count(size.descriptor_count + (count * sets) as u32);
                }
            }
            let count = needed.iter().map(|(_, sets)| sets).sum::<usize>() as u32;
            let info = vk::DescriptorPoolCreateInfo::default().max_sets(count).pool_sizes(&sizes);
            self.pool = gpu.device.create_descriptor_pool(&info, None).map_err(fail("descriptor pool"))?;

            let own = |texture: usize| self.images[texture].view;
            let set_for = |step: &Step| -> Result<vk::DescriptorSet> {
                if shared.is_some() && self.touches_shared(step) {
                    return Ok(vk::DescriptorSet::null());
                }
                let set = self.allocate(gpu, kernels, step)?;
                self.point(gpu, kernels, set, step, &own);
                Ok(set)
            };
            let all = |turns: &[Vec<Step>]| turns.iter().map(|steps| steps.iter().map(set_for).collect::<Result<Vec<_>>>()).collect::<Result<Vec<_>>>();
            let (source, between) = (all(&self.plan.source)?, all(&self.plan.between)?);
            if let Some((inputs, outputs)) = shared {
                let step = |turns: &'_ [Vec<Step>]| turns[0].iter().position(|step| self.touches_shared(step)).ok_or("the plan reads no frames");
                let (reads, draws) = (&self.plan.source[0][step(&self.plan.source)?], &self.plan.between[0][step(&self.plan.between)?]);
                let mut reading = Vec::new();
                for &view in inputs {
                    let set = self.allocate(gpu, kernels, reads)?;
                    self.point(gpu, kernels, set, reads, &|texture| if self.is_shared(texture) { view } else { own(texture) });
                    reading.push(set);
                }
                let mut drawing = Vec::new();
                for &view in outputs {
                    let set = self.allocate(gpu, kernels, draws)?;
                    self.point(gpu, kernels, set, draws, &|texture| if self.is_shared(texture) { view } else { own(texture) });
                    drawing.push(set);
                }
                (self.reading, self.drawing) = (reading, drawing);
            }
            (self.source, self.between) = (source, between);
            Ok(())
        }
    }

    unsafe fn allocate(&self, gpu: &Gpu, kernels: &Kernels, step: &Step) -> Result<vk::DescriptorSet> {
        let layouts = [self.kernel(kernels, step)?.set_layout];
        let info = vk::DescriptorSetAllocateInfo::default().descriptor_pool(self.pool).set_layouts(&layouts);
        // SAFETY: as in `build`; the pool was made with room for every set.
        Ok(unsafe { gpu.device.allocate_descriptor_sets(&info) }.map_err(fail("descriptor set"))?[0])
    }

    fn kernel<'a>(&self, kernels: &'a Kernels, step: &Step) -> Result<&'a Built> {
        let id = self.ids[step.shader];
        kernels.built.get(&id).ok_or_else(|| format!("shader {id} wasn't built"))
    }

    /// Fills `set` with what `step` binds.
    unsafe fn point(&self, gpu: &Gpu, kernels: &Kernels, set: vk::DescriptorSet, step: &Step, view: &dyn Fn(usize) -> vk::ImageView) {
        // SAFETY: the card isn't using the set, and everything it is pointed at outlives it.
        unsafe {
            let write = |binding: u32, kind| vk::WriteDescriptorSet::default().dst_set(set).dst_binding(binding).descriptor_type(kind);
            let image = |binding: u32, kind, sampler, image_view| {
                let info = [vk::DescriptorImageInfo { sampler, image_view, image_layout: vk::ImageLayout::GENERAL }];
                gpu.device.update_descriptor_sets(&[write(binding, kind).image_info(&info)], &[]);
            };
            if let Some(buffer) = step.buffer {
                let info = [vk::DescriptorBufferInfo { buffer: self.constants.buffer, offset: buffer as u64 * CONSTANTS_APART, range: CONSTANTS_SIZE }];
                gpu.device.update_descriptor_sets(&[write(0, vk::DescriptorType::UNIFORM_BUFFER).buffer_info(&info)], &[]);
            }
            for (i, kind) in step.samplers.iter().enumerate() {
                let sampler = kernels.samplers[match kind {
                    Sampler::Black => 0,
                    Sampler::White => 1,
                    Sampler::Clamp => 2,
                }];
                image(16 + i as u32, vk::DescriptorType::SAMPLER, sampler, vk::ImageView::null());
            }
            for (i, input) in step.inputs.iter().enumerate() {
                let view = match input {
                    Some(texture) => view(*texture),
                    None if gpu.null_descriptors => vk::ImageView::null(),
                    None => kernels.empty.list[0].view,
                };
                image(32 + i as u32, vk::DescriptorType::SAMPLED_IMAGE, vk::Sampler::null(), view);
            }
            for (i, &output) in step.outputs.iter().enumerate() {
                image(48 + i as u32, vk::DescriptorType::STORAGE_IMAGE, vk::Sampler::null(), view(output));
            }
        }
    }

    unsafe fn write_constants(&self, buffers: &[Buffer], t: f32) {
        for &buffer in buffers {
            // SAFETY: the buffer is mapped, has room for every kind, and the card isn't reading it.
            unsafe { self.constants.at.byte_add(buffer as usize * CONSTANTS_APART as usize).cast::<plan::Constants>().write(self.quality.constants(buffer, t)) };
        }
    }

    /// Sets where the next frame drawn lies, from the processor. The card must have finished the last one.
    #[allow(dead_code)]
    pub unsafe fn set_time(&self, t: f32) {
        // SAFETY: the caller's promise.
        unsafe { self.write_constants(&TIMED, t) };
    }

    /// Records setting where the next frame drawn lies, for after everything recorded before.
    pub unsafe fn record_time(&self, gpu: &Gpu, command: vk::CommandBuffer, t: f32) {
        // SAFETY: `command` is recording, and `record_between` waits for these writes.
        unsafe {
            gpu.settle(command);
            for buffer in TIMED {
                let constants = self.quality.constants(buffer, t);
                let bytes = std::slice::from_raw_parts(constants.as_ptr().cast::<u8>(), CONSTANTS_SIZE as usize);
                gpu.device.cmd_update_buffer(command, self.constants.buffer, buffer as u64 * CONSTANTS_APART, bytes);
            }
        }
    }

    /// The images this keeps in the general layout, black before the first dispatch.
    pub fn all_images(&self) -> impl Iterator<Item = vk::Image> {
        self.own.list.iter().map(|image| image.image)
    }

    /// Records the blacking out of what carries over from frame to frame, for after a first frame.
    pub unsafe fn record_clear_state(&self, gpu: &Gpu, command: vk::CommandBuffer) {
        if self.plan.state.is_empty() {
            return;
        }
        // SAFETY: `command` is recording, and every image is in the general layout.
        unsafe {
            gpu.settle(command);
            for &index in &self.plan.state {
                gpu.device.cmd_clear_color_image(command, self.images[index].image, vk::ImageLayout::GENERAL, &vk::ClearColorValue::default(), &[whole()]);
            }
        }
    }

    /// Records what runs for a source frame at `turn` (mod the plan's period). `input` is the shared input to read, where
    /// there are any.
    pub unsafe fn record_source(&self, gpu: &Gpu, kernels: &Kernels, command: vk::CommandBuffer, turn: usize, input: usize) {
        let shared = self.reading.get(input).copied();
        // SAFETY: `command` is recording, and `build` made a set for every step.
        unsafe { self.record(gpu, kernels, command, (&self.plan.source[turn], &self.source_waves[turn], &self.source[turn]), shared) }
    }

    /// Records the drawing of a frame after the source frame at `turn`. `shared` says between what and into what, where
    /// the pictures are the caller's; the card must have finished the last frame drawn into that output.
    pub unsafe fn record_between(&self, gpu: &Gpu, kernels: &Kernels, command: vk::CommandBuffer, turn: usize, shared: Option<Between>) {
        // SAFETY: as in `record_source`.
        unsafe {
            let steps = &self.plan.between[turn];
            let set = shared.map(|between| {
                let set = self.drawing[between.output];
                // The output's own view was put in when the set was made.
                for (i, input) in steps.iter().filter(|step| self.touches_shared(step)).flat_map(|step| step.inputs.iter().enumerate()) {
                    let Some(place) = input.and_then(|input| self.plan.inputs.iter().position(|&frame| frame == input)) else { continue };
                    let image_view = if place == turn % 2 { between.newest } else { between.previous };
                    let info = [vk::DescriptorImageInfo { sampler: vk::Sampler::null(), image_view, image_layout: vk::ImageLayout::GENERAL }];
                    let write =
                        vk::WriteDescriptorSet::default().dst_set(set).dst_binding(32 + i as u32).descriptor_type(vk::DescriptorType::SAMPLED_IMAGE).image_info(&info);
                    gpu.device.update_descriptor_sets(&[write], &[]);
                }
                set
            });
            self.record(gpu, kernels, command, (steps, &self.between_waves[turn], &self.between[turn]), set);
        }
    }

    /// Runs the steps wave by wave. Before the first one it waits for all of LSFG's earlier work, and from then on only
    /// for the textures the next wave needs. `shared` stands in for the set of the step that touches the caller's pictures.
    unsafe fn record(
        &self,
        gpu: &Gpu,
        kernels: &Kernels,
        command: vk::CommandBuffer,
        (steps, waves, sets): (&[Step], &[Wave], &[vk::DescriptorSet]),
        shared: Option<vk::DescriptorSet>,
    ) {
        // SAFETY: as in `record_source`.
        unsafe {
            gpu.settle(command);
            for wave in waves {
                if !wave.barriers.is_empty() {
                    let barriers: Vec<_> = wave.barriers.iter().map(|barrier| self.barrier(barrier)).collect();
                    gpu.change(command, (vk::PipelineStageFlags::COMPUTE_SHADER, vk::PipelineStageFlags::COMPUTE_SHADER), &barriers);
                }
                for &place in &wave.steps {
                    let step = &steps[place];
                    let set = shared.filter(|_| self.touches_shared(step)).unwrap_or(sets[place]);
                    let Some(built) = kernels.built.get(&self.ids[step.shader]) else { continue };
                    gpu.device.cmd_bind_pipeline(command, vk::PipelineBindPoint::COMPUTE, built.pipeline);
                    gpu.device.cmd_bind_descriptor_sets(command, vk::PipelineBindPoint::COMPUTE, built.layout, 0, &[set], &[]);
                    gpu.device.cmd_dispatch(command, step.groups.0, step.groups.1, 1);
                }
            }
        }
    }

    fn barrier(&self, barrier: &Barrier) -> vk::ImageMemoryBarrier<'static> {
        // After a read there is nothing to make visible: waiting is enough.
        let from = if barrier.from == Use::Written { vk::AccessFlags::SHADER_WRITE } else { vk::AccessFlags::empty() };
        let to = if barrier.to == Use::Written { vk::AccessFlags::SHADER_WRITE } else { vk::AccessFlags::SHADER_READ };
        change(self.images[barrier.texture].image, from, to)
    }

    pub unsafe fn destroy(&self, gpu: &Gpu) {
        // SAFETY: the caller has waited for the card, and nothing made here is used again.
        unsafe {
            gpu.device.destroy_descriptor_pool(self.pool, None);
            gpu.destroy_images(&self.own);
            gpu.destroy_buffer(&self.constants);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan::tests::plans;

    /// The pipelines are shared by all tiers, by shader id.
    #[test]
    fn a_shader_binds_the_same_in_every_plan() {
        let mut known: HashMap<u32, Shape> = HashMap::new();
        for (quality, size, plan) in plans() {
            for (id, shape) in shapes(&plan, quality) {
                assert_eq!(*known.entry(id).or_insert(shape), shape, "shader {id} at {size:?}");
            }
        }
    }

    #[test]
    fn constants_lie_apart_in_one_buffer() {
        for (place, buffer) in BUFFERS.into_iter().enumerate() {
            assert_eq!(buffer as usize, place);
        }
        const { assert!(CONSTANTS_SIZE <= CONSTANTS_APART) };
    }
}

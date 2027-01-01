//! What is done with whole frames on the card, beside the network and on its device: each is made small for the network,
//! and the motion it finds is laid over them at their own size. Frames are never copied; only on a driver that doesn't let
//! a program write into a shared picture is one drawn beside it and copied over.
//!
//! Every call waits for the card. The caller has a thread for that.

use std::time::{Duration, Instant};

use ash::vk;

use crate::cut::is_cut;
use crate::network::{Network, Planes, Program};

pub type Result<T> = std::result::Result<T, String>;

pub fn fail<E: std::fmt::Debug>(what: &'static str) -> impl Fn(E) -> String {
    move |error| format!("{what}: {error:?}")
}

pub const PICTURE: vk::Format = vk::Format::R8G8B8A8_UNORM;

/// How often and how long a card is tried before the first frame.
const WARM_ROUNDS: usize = 8;
const WARM_TIME: Duration = Duration::from_millis(250);

const THUMB: (i32, i32) = (64, 36);
const WORK: vk::PipelineStageFlags = vk::PipelineStageFlags::COMPUTE_SHADER;
/// Longer than this is a card that hangs.
const PATIENCE_NS: u64 = 2_000_000_000;

/// A whole frame's picture, in the layout GENERAL.
#[derive(Clone, Copy)]
pub struct Picture {
    pub image: vk::Image,
    pub view: vk::ImageView,
}

struct Kernel {
    sets: vk::DescriptorSetLayout,
    layout: vk::PipelineLayout,
    pipeline: vk::Pipeline,
    set: vk::DescriptorSet,
}

#[derive(Clone, Copy)]
enum Bound {
    Read(vk::ImageView),
    Written(vk::ImageView),
    Numbers(vk::Buffer, u64, u64),
}

impl Bound {
    fn kind(self) -> vk::DescriptorType {
        match self {
            Bound::Read(_) => vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
            Bound::Written(_) => vk::DescriptorType::STORAGE_IMAGE,
            Bound::Numbers(..) => vk::DescriptorType::STORAGE_BUFFER,
        }
    }
}

/// Memory of the card with one image or one buffer in it.
struct Own {
    memory: vk::DeviceMemory,
    image: vk::Image,
    view: vk::ImageView,
    buffer: vk::Buffer,
    at: *const u32,
}

impl Default for Own {
    fn default() -> Self {
        Self { memory: vk::DeviceMemory::null(), image: vk::Image::null(), view: vk::ImageView::null(), buffer: vk::Buffer::null(), at: std::ptr::null() }
    }
}

/// A frame taken in: where its picture is, the network's slot for it, and the size it was looked at in.
#[derive(Clone, Copy)]
struct Taken {
    input: usize,
    slot: usize,
    shorter: u32,
}

pub struct Card {
    pub device: ash::Device,
    network: Network,
    size: (u32, u32),
    inputs: Vec<Picture>,
    outputs: Vec<Picture>,
    /// Whether the pictures are OpenGL's too, and are handed over and back around every use.
    shared: bool,
    /// The shorter side the network looks at, by tier.
    tiers: Vec<u32>,
    /// What is drawn into before a copy, if the outputs can't be written by a program.
    beside: Option<Own>,
    thumb: Own,
    seen: [Vec<u8>; 2],
    kernels: Vec<Kernel>,
    sampler: vk::Sampler,
    descriptors: vk::DescriptorPool,
    commands: vk::CommandPool,
    command: vk::CommandBuffer,
    fence: vk::Fence,
    pair: Option<(Taken, Taken)>,
}

// SAFETY: it has one owner, and every handle in it may be used from any thread that has it alone.
unsafe impl Send for Card {}

pub fn whole() -> vk::ImageSubresourceRange {
    vk::ImageSubresourceRange::default().aspect_mask(vk::ImageAspectFlags::COLOR).level_count(1).layer_count(1)
}

fn change(image: vk::Image, from: vk::AccessFlags, to: vk::AccessFlags) -> vk::ImageMemoryBarrier<'static> {
    vk::ImageMemoryBarrier::default()
        .image(image)
        .subresource_range(whole())
        .old_layout(vk::ImageLayout::GENERAL)
        .new_layout(vk::ImageLayout::GENERAL)
        .src_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
        .dst_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
        .src_access_mask(from)
        .dst_access_mask(to)
}

fn push_words(values: &[i32]) -> Vec<u8> {
    values.iter().flat_map(|value| value.to_ne_bytes()).collect()
}

impl Card {
    /// The instance and the device `network` runs on, for making pictures with before `new`. `entry` has to stay loaded.
    ///
    /// # Safety
    /// `network` outlives both.
    pub unsafe fn device(entry: &ash::Entry, network: &Network) -> (ash::Instance, ash::Device) {
        // SAFETY: ncnn made both and keeps them until the process ends.
        unsafe {
            let instance = ash::Instance::load(entry.static_fn(), network.handles.instance);
            let device = ash::Device::load(instance.fp_v1_0(), network.handles.device);
            (instance, device)
        }
    }

    /// `written` says that a program may write into the outputs; else they are copied into. The pictures stay the caller's, and
    /// have to outlive this. Puts them in the layout they keep.
    ///
    /// # Safety
    /// `instance` and `device` came from [`Card::device`] for this `network`, and the pictures are `size` large, new, and made
    /// on that device for what they are used for here.
    #[allow(clippy::too_many_arguments)]
    pub unsafe fn new(
        instance: &ash::Instance,
        device: ash::Device,
        network: Network,
        size: (u32, u32),
        tiers: &[u32],
        inputs: Vec<Picture>,
        outputs: Vec<Picture>,
        written: bool,
        shared: bool,
    ) -> Result<Self> {
        let mut card = Self {
            device,
            network,
            size,
            inputs,
            outputs,
            shared,
            tiers: tiers.to_vec(),
            beside: None,
            thumb: Own::default(),
            seen: [Vec::new(), Vec::new()],
            kernels: Vec::new(),
            sampler: vk::Sampler::null(),
            descriptors: vk::DescriptorPool::null(),
            commands: vk::CommandPool::null(),
            command: vk::CommandBuffer::null(),
            fence: vk::Fence::null(),
            pair: None,
        };
        // SAFETY: as the caller says. What is made before a failure is freed by `drop`.
        unsafe { card.build(instance, written) }?;
        Ok(card)
    }

    unsafe fn build(&mut self, instance: &ash::Instance, written: bool) -> Result<()> {
        // SAFETY: every handle is made here on a live device.
        unsafe {
            let device = self.device.clone();
            let kinds = instance.get_physical_device_memory_properties(self.network.handles.physical);
            let info = vk::CommandPoolCreateInfo::default().queue_family_index(self.network.handles.family).flags(vk::CommandPoolCreateFlags::RESET_COMMAND_BUFFER);
            self.commands = device.create_command_pool(&info, None).map_err(fail("commands"))?;
            let info = vk::CommandBufferAllocateInfo::default().command_pool(self.commands).command_buffer_count(1);
            self.command = device.allocate_command_buffers(&info).map_err(fail("commands"))?[0];
            self.fence = device.create_fence(&vk::FenceCreateInfo::default(), None).map_err(fail("fence"))?;
            let edge = vk::SamplerAddressMode::CLAMP_TO_EDGE;
            let info = vk::SamplerCreateInfo::default()
                .mag_filter(vk::Filter::LINEAR)
                .min_filter(vk::Filter::LINEAR)
                .address_mode_u(edge)
                .address_mode_v(edge)
                .address_mode_w(edge);
            self.sampler = device.create_sampler(&info, None).map_err(fail("sampler"))?;
            let sizes = [vk::DescriptorType::COMBINED_IMAGE_SAMPLER, vk::DescriptorType::STORAGE_IMAGE, vk::DescriptorType::STORAGE_BUFFER]
                .map(|kind| vk::DescriptorPoolSize::default().ty(kind).descriptor_count(8));
            self.descriptors =
                device.create_descriptor_pool(&vk::DescriptorPoolCreateInfo::default().max_sets(3).pool_sizes(&sizes), None).map_err(fail("descriptors"))?;
            let (read, numbers) = (vk::DescriptorType::COMBINED_IMAGE_SAMPLER, vk::DescriptorType::STORAGE_BUFFER);
            self.add_kernel(Program::Shrink, &[read, numbers], 5)?;
            self.add_kernel(Program::Thumb, &[read, numbers], 2)?;
            self.add_kernel(Program::Blend, &[read, read, numbers, numbers, vk::DescriptorType::STORAGE_IMAGE], 6)?;

            let words = (THUMB.0 * THUMB.1) as usize;
            self.thumb = Self::host_words(&device, &kinds, words)?;
            if !written {
                self.beside = Some(Self::beside(&device, &kinds, self.size)?);
            }
            let pictures = self.inputs.iter().chain(&self.outputs).map(|picture| (picture.image, self.shared));
            let changes: Vec<_> = pictures
                .chain(self.beside.iter().map(|own| (own.image, false)))
                .map(|(image, shared)| {
                    let kept = change(image, vk::AccessFlags::empty(), vk::AccessFlags::empty()).old_layout(vk::ImageLayout::UNDEFINED);
                    if shared { kept.src_queue_family_index(self.network.handles.family).dst_queue_family_index(vk::QUEUE_FAMILY_FOREIGN_EXT) } else { kept }
                })
                .collect();
            self.run(|device, command| {
                let (top, bottom) = (vk::PipelineStageFlags::TOP_OF_PIPE, vk::PipelineStageFlags::BOTTOM_OF_PIPE);
                device.cmd_pipeline_barrier(command, top, bottom, vk::DependencyFlags::empty(), &[], &[], &changes);
            })
        }
    }

    fn memory_kind(kinds: &vk::PhysicalDeviceMemoryProperties, allowed: u32, wanted: vk::MemoryPropertyFlags) -> Option<u32> {
        (0..kinds.memory_type_count).find(|&at| allowed & (1 << at) != 0 && kinds.memory_types[at as usize].property_flags.contains(wanted))
    }

    unsafe fn host_words(device: &ash::Device, kinds: &vk::PhysicalDeviceMemoryProperties, words: usize) -> Result<Own> {
        let mut own = Own::default();
        // SAFETY: a failure frees what came before it.
        let made = unsafe {
            (|| {
                own.buffer = device
                    .create_buffer(&vk::BufferCreateInfo::default().size(4 * words as u64).usage(vk::BufferUsageFlags::STORAGE_BUFFER), None)
                    .map_err(fail("buffer"))?;
                let needs = device.get_buffer_memory_requirements(own.buffer);
                let host = vk::MemoryPropertyFlags::HOST_VISIBLE | vk::MemoryPropertyFlags::HOST_COHERENT;
                let kind = Self::memory_kind(kinds, needs.memory_type_bits, host | vk::MemoryPropertyFlags::HOST_CACHED)
                    .or_else(|| Self::memory_kind(kinds, needs.memory_type_bits, host));
                let info = vk::MemoryAllocateInfo::default().allocation_size(needs.size).memory_type_index(kind.ok_or("no memory the processor can read")?);
                own.memory = device.allocate_memory(&info, None).map_err(fail("memory"))?;
                device.bind_buffer_memory(own.buffer, own.memory, 0).map_err(fail("memory"))?;
                own.at = device.map_memory(own.memory, 0, vk::WHOLE_SIZE, vk::MemoryMapFlags::empty()).map_err(fail("memory"))?.cast();
                Ok(())
            })()
        };
        Self::kept(device, own, made)
    }

    unsafe fn beside(device: &ash::Device, kinds: &vk::PhysicalDeviceMemoryProperties, (width, height): (u32, u32)) -> Result<Own> {
        let mut own = Own::default();
        // SAFETY: a failure frees what came before it.
        let made = unsafe {
            (|| {
                let info = vk::ImageCreateInfo::default()
                    .image_type(vk::ImageType::TYPE_2D)
                    .format(PICTURE)
                    .extent(vk::Extent3D { width, height, depth: 1 })
                    .mip_levels(1)
                    .array_layers(1)
                    .samples(vk::SampleCountFlags::TYPE_1)
                    .usage(vk::ImageUsageFlags::STORAGE | vk::ImageUsageFlags::TRANSFER_SRC);
                own.image = device.create_image(&info, None).map_err(fail("picture"))?;
                let needs = device.get_image_memory_requirements(own.image);
                let kind = Self::memory_kind(kinds, needs.memory_type_bits, vk::MemoryPropertyFlags::DEVICE_LOCAL).ok_or("no memory for a picture")?;
                own.memory =
                    device.allocate_memory(&vk::MemoryAllocateInfo::default().allocation_size(needs.size).memory_type_index(kind), None).map_err(fail("memory"))?;
                device.bind_image_memory(own.image, own.memory, 0).map_err(fail("memory"))?;
                own.view = view(device, own.image)?;
                Ok(())
            })()
        };
        Self::kept(device, own, made)
    }

    fn kept(device: &ash::Device, own: Own, made: Result<()>) -> Result<Own> {
        if made.is_err() {
            // SAFETY: nothing uses it yet.
            unsafe { free(device, &own) };
        }
        made.map(|()| own)
    }

    unsafe fn add_kernel(&mut self, program: Program, kinds: &[vk::DescriptorType], words: u32) -> Result<()> {
        let code = self.network.program(program)?;
        let device = &self.device;
        let mut kernel =
            Kernel { sets: vk::DescriptorSetLayout::null(), layout: vk::PipelineLayout::null(), pipeline: vk::Pipeline::null(), set: vk::DescriptorSet::null() };
        // SAFETY: the device is live, and `drop` frees what was made even when a later step fails.
        let made = unsafe {
            (|| {
                let bindings: Vec<_> = (0..)
                    .zip(kinds)
                    .map(|(at, &kind)| {
                        vk::DescriptorSetLayoutBinding::default().binding(at).descriptor_type(kind).descriptor_count(1).stage_flags(vk::ShaderStageFlags::COMPUTE)
                    })
                    .collect();
                kernel.sets = device.create_descriptor_set_layout(&vk::DescriptorSetLayoutCreateInfo::default().bindings(&bindings), None).map_err(fail("layout"))?;
                let (sets, range) = ([kernel.sets], [vk::PushConstantRange::default().stage_flags(vk::ShaderStageFlags::COMPUTE).size(4 * words)]);
                kernel.layout = device
                    .create_pipeline_layout(&vk::PipelineLayoutCreateInfo::default().set_layouts(&sets).push_constant_ranges(&range), None)
                    .map_err(fail("layout"))?;
                let module = device.create_shader_module(&vk::ShaderModuleCreateInfo::default().code(&code), None).map_err(fail("program"))?;
                let stage = vk::PipelineShaderStageCreateInfo::default().stage(vk::ShaderStageFlags::COMPUTE).module(module).name(c"main");
                let info = [vk::ComputePipelineCreateInfo::default().stage(stage).layout(kernel.layout)];
                let pipelines = device.create_compute_pipelines(vk::PipelineCache::null(), &info, None);
                device.destroy_shader_module(module, None);
                kernel.pipeline = pipelines.map_err(|(_, error)| fail("program")(error))?[0];
                kernel.set = device
                    .allocate_descriptor_sets(&vk::DescriptorSetAllocateInfo::default().descriptor_pool(self.descriptors).set_layouts(&sets))
                    .map_err(fail("descriptors"))?[0];
                Ok(())
            })()
        };
        self.kernels.push(kernel);
        made
    }

    /// Records with `record`, runs it and waits for it.
    unsafe fn run(&self, record: impl FnOnce(&ash::Device, vk::CommandBuffer)) -> Result<()> {
        let device = &self.device;
        // SAFETY: the card is done with what `command` held: every call waits for it below.
        unsafe {
            let once = vk::CommandBufferBeginInfo::default().flags(vk::CommandBufferUsageFlags::ONE_TIME_SUBMIT);
            device.begin_command_buffer(self.command, &once).map_err(fail("record"))?;
            record(device, self.command);
            device.end_command_buffer(self.command).map_err(fail("record"))?;
            device.reset_fences(&[self.fence]).map_err(fail("fence"))?;
            self.network.submit(self.command, self.fence)?;
            device.wait_for_fences(&[self.fence], true, PATIENCE_NS).map_err(fail("the card stopped answering"))
        }
    }

    unsafe fn dispatch(&self, command: vk::CommandBuffer, program: Program, bound: &[Bound], words: &[i32], (width, height): (i32, i32), (wide, high): (i32, i32)) {
        let (device, kernel) = (&self.device, &self.kernels[program as usize]);
        let images: Vec<_> = bound
            .iter()
            .map(|bound| match *bound {
                Bound::Read(view) | Bound::Written(view) => {
                    [vk::DescriptorImageInfo::default().sampler(self.sampler).image_view(view).image_layout(vk::ImageLayout::GENERAL)]
                }
                Bound::Numbers(..) => [vk::DescriptorImageInfo::default()],
            })
            .collect();
        let buffers: Vec<_> = bound
            .iter()
            .map(|bound| match *bound {
                Bound::Numbers(buffer, offset, range) => [vk::DescriptorBufferInfo::default().buffer(buffer).offset(offset).range(range)],
                _ => [vk::DescriptorBufferInfo::default()],
            })
            .collect();
        let writes: Vec<_> = (0..)
            .zip(bound)
            .map(|(at, bound)| {
                let write = vk::WriteDescriptorSet::default().dst_set(kernel.set).dst_binding(at).descriptor_type(bound.kind()).descriptor_count(1);
                if matches!(bound, Bound::Numbers(..)) { write.buffer_info(&buffers[at as usize]) } else { write.image_info(&images[at as usize]) }
            })
            .collect();
        // SAFETY: `command` is recording, and nothing the card still works on uses the set.
        unsafe {
            device.update_descriptor_sets(&writes, &[]);
            device.cmd_bind_pipeline(command, vk::PipelineBindPoint::COMPUTE, kernel.pipeline);
            device.cmd_bind_descriptor_sets(command, vk::PipelineBindPoint::COMPUTE, kernel.layout, 0, &[kernel.set], &[]);
            device.cmd_push_constants(command, kernel.layout, vk::ShaderStageFlags::COMPUTE, 0, &push_words(words));
            device.cmd_dispatch(command, (width as u32).div_ceil(wide as u32), (height as u32).div_ceil(high as u32), 1);
        }
    }

    /// Takes a picture from OpenGL, or orders its uses when it isn't shared.
    fn taken(&self, image: vk::Image, access: vk::AccessFlags) -> vk::ImageMemoryBarrier<'static> {
        let taken = change(image, vk::AccessFlags::empty(), access);
        if self.shared { taken.src_queue_family_index(vk::QUEUE_FAMILY_FOREIGN_EXT).dst_queue_family_index(self.network.handles.family) } else { taken }
    }

    fn given(&self, image: vk::Image, access: vk::AccessFlags) -> vk::ImageMemoryBarrier<'static> {
        let given = change(image, access, vk::AccessFlags::empty());
        if self.shared { given.src_queue_family_index(self.network.handles.family).dst_queue_family_index(vk::QUEUE_FAMILY_FOREIGN_EXT) } else { given }
    }

    fn shrink(&self, command: vk::CommandBuffer, input: usize, to: Planes) {
        let words = [self.size.0 as i32, self.size.1 as i32, to.width, to.height, to.cstep];
        // SAFETY: `command` is recording, and the picture has been taken.
        unsafe {
            self.dispatch(
                command,
                Program::Shrink,
                &[Bound::Read(self.inputs[input].view), Bound::Numbers(to.buffer, to.offset, to.size)],
                &words,
                (to.width, to.height),
                (8, 8),
            )
        };
    }

    /// Looks at the frame in input `input`, in `tier`'s size. `prime` forgets the frames before it. Returns whether it starts
    /// another shot than the frame before it.
    pub fn push(&mut self, input: usize, prime: bool, tier: usize) -> Result<bool> {
        let shorter = self.tiers[tier.min(self.tiers.len() - 1)];
        let held = self.pair.map_or(Vec::new(), |(first, second)| vec![first.input, second.input]);
        let mut before = if prime { None } else { self.pair.map(|(_, after)| after) };
        // The pictures that aren't looked at any more go back to OpenGL.
        let mut leaving: Vec<usize> = held.into_iter().filter(|&input| before.is_none_or(|before| before.input != input)).collect();
        leaving.dedup();
        let slot = before.map_or(0, |before| 1 - before.slot);

        if let Some(kept) = before.as_mut().filter(|kept| kept.shorter != shorter) {
            let small = self.network.room(kept.slot, self.size, shorter)?;
            let input = kept.input;
            // SAFETY: the picture is still taken.
            unsafe { self.run(|_, command| self.shrink(command, input, small)) }?;
            self.network.look(kept.slot)?;
            kept.shorter = shorter;
        }
        let small = self.network.room(slot, self.size, shorter)?;
        let taken = [self.taken(self.inputs[input].image, vk::AccessFlags::SHADER_READ)];
        let given: Vec<_> = leaving.iter().map(|&left| self.given(self.inputs[left].image, vk::AccessFlags::empty())).collect();
        // SAFETY: OpenGL is done with the picture, and everything else recorded here is this engine's own.
        unsafe {
            self.run(|device, command| {
                device.cmd_pipeline_barrier(command, WORK, WORK, vk::DependencyFlags::empty(), &[], &[], &taken);
                self.shrink(command, input, small);
                self.dispatch(
                    command,
                    Program::Thumb,
                    &[Bound::Read(self.inputs[input].view), Bound::Numbers(self.thumb.buffer, 0, vk::WHOLE_SIZE)],
                    &[THUMB.0, THUMB.1],
                    THUMB,
                    (8, 4),
                );
                let read = [vk::MemoryBarrier::default().src_access_mask(vk::AccessFlags::SHADER_WRITE).dst_access_mask(vk::AccessFlags::HOST_READ)];
                device.cmd_pipeline_barrier(command, WORK, vk::PipelineStageFlags::HOST, vk::DependencyFlags::empty(), &read, &[], &[]);
                if !given.is_empty() {
                    device.cmd_pipeline_barrier(command, WORK, vk::PipelineStageFlags::BOTTOM_OF_PIPE, vk::DependencyFlags::empty(), &[], &[], &given);
                }
            })
        }?;
        self.network.look(slot)?;
        // SAFETY: the buffer is mapped, that long, and written.
        let thumb = unsafe { std::slice::from_raw_parts(self.thumb.at, (THUMB.0 * THUMB.1) as usize) };
        self.seen[slot] = thumb.iter().map(|&value| value as u8).collect();
        let now = Taken { input, slot, shorter };
        self.pair = Some((before.unwrap_or(now), now));
        Ok(before.is_some() && is_cut(self.seen[1 - slot].iter().copied().zip(self.seen[slot].iter().copied())))
    }

    /// Draws the frame `t` of the way between the last two pushed into output `output`.
    pub fn draw(&mut self, output: usize, t: f32) -> Result<()> {
        let Some((before, after)) = self.pair else { return Err("there is nothing to draw from".into()) };
        let (flow, mask) = self.network.find(before.slot, after.slot, t)?;
        let (width, height) = (self.size.0 as i32, self.size.1 as i32);
        let words = [width, height, flow.width, flow.height, flow.cstep, mask.cstep];
        let target = self.outputs[output];
        let written = if self.beside.is_some() { vk::AccessFlags::TRANSFER_WRITE } else { vk::AccessFlags::SHADER_WRITE };
        let ends = if self.beside.is_some() { vk::PipelineStageFlags::TRANSFER } else { WORK };
        let (taken, given) = ([self.taken(target.image, written)], [self.given(target.image, written)]);
        let bound = [
            Bound::Read(self.inputs[before.input].view),
            Bound::Read(self.inputs[after.input].view),
            Bound::Numbers(flow.buffer, flow.offset, flow.size),
            Bound::Numbers(mask.buffer, mask.offset, mask.size),
            Bound::Written(self.beside.as_ref().map_or(target.view, |own| own.view)),
        ];
        // SAFETY: both frames are taken, and the output was given back.
        unsafe {
            self.run(|device, command| {
                let none = vk::DependencyFlags::empty();
                // ncnn's last writes were in a submission of its own.
                let numbers = [vk::MemoryBarrier::default()
                    .src_access_mask(vk::AccessFlags::SHADER_WRITE | vk::AccessFlags::TRANSFER_WRITE)
                    .dst_access_mask(vk::AccessFlags::SHADER_READ)];
                device.cmd_pipeline_barrier(command, WORK | vk::PipelineStageFlags::TRANSFER, WORK | ends, none, &numbers, &[], &taken);
                self.dispatch(command, Program::Blend, &bound, &words, (width, height), (8, 8));
                if let Some(own) = &self.beside {
                    let drawn = [change(own.image, vk::AccessFlags::SHADER_WRITE, vk::AccessFlags::TRANSFER_READ)];
                    device.cmd_pipeline_barrier(command, WORK, ends, none, &[], &[], &drawn);
                    let layers = vk::ImageSubresourceLayers::default().aspect_mask(vk::ImageAspectFlags::COLOR).layer_count(1);
                    let copy = [vk::ImageCopy::default().src_subresource(layers).dst_subresource(layers).extent(vk::Extent3D {
                        width: self.size.0,
                        height: self.size.1,
                        depth: 1,
                    })];
                    device.cmd_copy_image(command, own.image, vk::ImageLayout::GENERAL, target.image, vk::ImageLayout::GENERAL, &copy);
                }
                device.cmd_pipeline_barrier(command, ends, vk::PipelineStageFlags::BOTTOM_OF_PIPE, none, &[], &[], &given);
            })
        }
    }

    /// How long the card was left alone on purpose since the last call.
    pub fn rested(&mut self) -> Duration {
        self.network.rested()
    }

    /// Runs everything at `tier`, so that every program is compiled before the first frame, and writes them down. Returns how
    /// long the card then takes over a source frame and over one drawn, to start with what it can do. That is the best of
    /// several: a card that was idle runs slowly at first.
    pub fn warm(&mut self, tier: usize) -> Result<(Duration, Duration)> {
        self.push(0, true, tier)?;
        self.push(1, false, tier)?;
        self.draw(0, 0.5)?;
        self.rested();
        let (mut source, mut drawn) = (Duration::MAX, Duration::MAX);
        let begun = Instant::now();
        for round in 0..WARM_ROUNDS {
            if round > 0 && begun.elapsed() > WARM_TIME {
                break;
            }
            let started = Instant::now();
            self.push((2 + round) % self.inputs.len(), false, tier)?;
            source = source.min(started.elapsed().saturating_sub(self.rested()));
            let started = Instant::now();
            self.draw(0, 0.5)?;
            drawn = drawn.min(started.elapsed().saturating_sub(self.rested()));
        }
        let held = self.pair.map_or(Vec::new(), |(before, after)| vec![before.input, after.input]);
        let given: Vec<_> = held.into_iter().map(|input| self.given(self.inputs[input].image, vk::AccessFlags::empty())).collect();
        // SAFETY: nothing looks at them any more.
        unsafe {
            self.run(|device, command| device.cmd_pipeline_barrier(command, WORK, vk::PipelineStageFlags::BOTTOM_OF_PIPE, vk::DependencyFlags::empty(), &[], &[], &given))
        }?;
        self.pair = None;
        self.network.remember();
        Ok((source, drawn))
    }
}

pub unsafe fn view(device: &ash::Device, image: vk::Image) -> Result<vk::ImageView> {
    let info = vk::ImageViewCreateInfo::default().image(image).view_type(vk::ImageViewType::TYPE_2D).format(PICTURE).subresource_range(whole());
    // SAFETY: the image is the device's.
    unsafe { device.create_image_view(&info, None) }.map_err(fail("view"))
}

unsafe fn free(device: &ash::Device, own: &Own) {
    // SAFETY: the caller knows that the card no longer uses it; what was never made is null, which is allowed.
    unsafe {
        device.destroy_image_view(own.view, None);
        device.destroy_image(own.image, None);
        device.destroy_buffer(own.buffer, None);
        device.free_memory(own.memory, None);
    }
}

impl Drop for Card {
    fn drop(&mut self) {
        // SAFETY: every call waits for the card, so it uses nothing of this any more. The device is ncnn's and stays.
        unsafe {
            for kernel in &self.kernels {
                self.device.destroy_pipeline(kernel.pipeline, None);
                self.device.destroy_pipeline_layout(kernel.layout, None);
                self.device.destroy_descriptor_set_layout(kernel.sets, None);
            }
            free(&self.device, &self.thumb);
            if let Some(own) = &self.beside {
                free(&self.device, own);
            }
            self.device.destroy_descriptor_pool(self.descriptors, None);
            self.device.destroy_sampler(self.sampler, None);
            self.device.destroy_fence(self.fence, None);
            self.device.destroy_command_pool(self.commands, None);
        }
    }
}

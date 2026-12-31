//! Runs the phone's side of RIFE on a PC: the same programs and the same `card.rs`, over ordinary pictures in place of shared
//! ones. Reads raw RGBA frames, leaves out every `gap - 1` in between, draws those, and says how close they come and how
//! long they take. `--save FILE` writes the frames drawn. With Vulkan's validation layer on, it shows what a phone's driver
//! would only be silent about.
//!
//! `neural-bench <frames.rgba> <width>x<height> [--side 540[,360…]] [--gap 2] [--copy] [--save made.rgba]`

#[path = "../card.rs"]
mod card;
#[path = "../../../lsfg/src/cut.rs"]
mod cut;
#[path = "../model.rs"]
mod model;
#[path = "../network.rs"]
mod network;

use std::io::Write as _;
use std::time::Instant;

use ash::vk;
use card::{Card, PICTURE, Picture, Result, fail, view, whole};
use network::Network;

const INPUTS: usize = 5;

/// Moves whole frames between the processor and the card's pictures. Everything waits: this isn't what is measured.
struct Desk {
    device: ash::Device,
    queue: vk::Queue,
    command: vk::CommandBuffer,
    buffer: vk::Buffer,
    at: *mut u8,
    extent: vk::Extent3D,
}

impl Desk {
    unsafe fn new(instance: &ash::Instance, device: &ash::Device, network: &Network, (width, height): (u32, u32)) -> Result<Self> {
        // SAFETY: everything is made here on a live device, and lives until the program ends.
        unsafe {
            let family = network.handles.family;
            let info = vk::CommandPoolCreateInfo::default().queue_family_index(family).flags(vk::CommandPoolCreateFlags::RESET_COMMAND_BUFFER);
            let pool = device.create_command_pool(&info, None).map_err(fail("commands"))?;
            let command =
                device.allocate_command_buffers(&vk::CommandBufferAllocateInfo::default().command_pool(pool).command_buffer_count(1)).map_err(fail("commands"))?[0];
            let usage = vk::BufferUsageFlags::TRANSFER_SRC | vk::BufferUsageFlags::TRANSFER_DST;
            let size = u64::from(width * height * 4);
            let buffer = device.create_buffer(&vk::BufferCreateInfo::default().size(size).usage(usage), None).map_err(fail("buffer"))?;
            let needs = device.get_buffer_memory_requirements(buffer);
            let wanted = vk::MemoryPropertyFlags::HOST_VISIBLE | vk::MemoryPropertyFlags::HOST_COHERENT | vk::MemoryPropertyFlags::HOST_CACHED;
            let memory = allocate(instance, device, network.handles.physical, needs, wanted)?;
            device.bind_buffer_memory(buffer, memory, 0).map_err(fail("memory"))?;
            let at = device.map_memory(memory, 0, vk::WHOLE_SIZE, vk::MemoryMapFlags::empty()).map_err(fail("memory"))?.cast();
            Ok(Self { device: device.clone(), queue: device.get_device_queue(family, 0), command, buffer, at, extent: vk::Extent3D { width, height, depth: 1 } })
        }
    }

    unsafe fn picture(&self, instance: &ash::Instance, physical: vk::PhysicalDevice, usage: vk::ImageUsageFlags) -> Result<Picture> {
        // SAFETY: as in `new`.
        unsafe {
            let info = vk::ImageCreateInfo::default()
                .image_type(vk::ImageType::TYPE_2D)
                .format(PICTURE)
                .extent(self.extent)
                .mip_levels(1)
                .array_layers(1)
                .samples(vk::SampleCountFlags::TYPE_1)
                .usage(usage | vk::ImageUsageFlags::TRANSFER_SRC | vk::ImageUsageFlags::TRANSFER_DST);
            let image = self.device.create_image(&info, None).map_err(fail("picture"))?;
            let memory = allocate(instance, &self.device, physical, self.device.get_image_memory_requirements(image), vk::MemoryPropertyFlags::DEVICE_LOCAL)?;
            self.device.bind_image_memory(image, memory, 0).map_err(fail("memory"))?;
            let seen = usage.intersects(vk::ImageUsageFlags::STORAGE | vk::ImageUsageFlags::SAMPLED);
            Ok(Picture { image, view: if seen { view(&self.device, image)? } else { vk::ImageView::null() } })
        }
    }

    unsafe fn copy(&self, picture: Picture, up: bool) -> Result<()> {
        // SAFETY: nothing else is running on the card.
        unsafe {
            self.device.begin_command_buffer(self.command, &vk::CommandBufferBeginInfo::default()).map_err(fail("record"))?;
            let any = vk::AccessFlags::MEMORY_READ | vk::AccessFlags::MEMORY_WRITE;
            let settle = [vk::ImageMemoryBarrier::default()
                .image(picture.image)
                .subresource_range(whole())
                .old_layout(vk::ImageLayout::GENERAL)
                .new_layout(vk::ImageLayout::GENERAL)
                .src_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
                .dst_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
                .src_access_mask(any)
                .dst_access_mask(any)];
            let all = vk::PipelineStageFlags::ALL_COMMANDS;
            self.device.cmd_pipeline_barrier(self.command, all, all, vk::DependencyFlags::empty(), &[], &[], &settle);
            let layers = vk::ImageSubresourceLayers::default().aspect_mask(vk::ImageAspectFlags::COLOR).layer_count(1);
            let region = [vk::BufferImageCopy::default().image_subresource(layers).image_extent(self.extent)];
            if up {
                self.device.cmd_copy_buffer_to_image(self.command, self.buffer, picture.image, vk::ImageLayout::GENERAL, &region);
            } else {
                self.device.cmd_copy_image_to_buffer(self.command, picture.image, vk::ImageLayout::GENERAL, self.buffer, &region);
            }
            self.device.cmd_pipeline_barrier(self.command, all, all, vk::DependencyFlags::empty(), &[], &[], &settle);
            self.device.end_command_buffer(self.command).map_err(fail("record"))?;
            self.device.queue_submit(self.queue, &[vk::SubmitInfo::default().command_buffers(&[self.command])], vk::Fence::null()).map_err(fail("submit"))?;
            self.device.queue_wait_idle(self.queue).map_err(fail("wait"))
        }
    }

    fn put(&self, picture: Picture, frame: &[u8]) -> Result<()> {
        // SAFETY: the buffer is as long as a frame.
        unsafe {
            std::ptr::copy_nonoverlapping(frame.as_ptr(), self.at, frame.len());
            self.copy(picture, true)
        }
    }

    fn get(&self, picture: Picture, length: usize) -> Result<Vec<u8>> {
        // SAFETY: the buffer is as long as a frame.
        unsafe {
            self.copy(picture, false)?;
            Ok(std::slice::from_raw_parts(self.at, length).to_vec())
        }
    }
}

unsafe fn allocate(
    instance: &ash::Instance,
    device: &ash::Device,
    physical: vk::PhysicalDevice,
    needs: vk::MemoryRequirements,
    wanted: vk::MemoryPropertyFlags,
) -> Result<vk::DeviceMemory> {
    // SAFETY: both are live.
    unsafe {
        let kinds = instance.get_physical_device_memory_properties(physical);
        let kind = (0..kinds.memory_type_count)
            .find(|&at| needs.memory_type_bits & (1 << at) != 0 && kinds.memory_types[at as usize].property_flags.contains(wanted))
            .ok_or("no memory of that kind")?;
        device.allocate_memory(&vk::MemoryAllocateInfo::default().allocation_size(needs.size).memory_type_index(kind), None).map_err(fail("memory"))
    }
}

/// Of the brightness alone, as the other engines were compared.
fn psnr(made: &[u8], wanted: &[u8]) -> f64 {
    let luma = |pixel: &[u8; 4]| 0.2126 * f64::from(pixel[0]) + 0.7152 * f64::from(pixel[1]) + 0.0722 * f64::from(pixel[2]);
    let error: f64 = made.as_chunks::<4>().0.iter().zip(wanted.as_chunks::<4>().0).map(|(a, b)| (luma(a) - luma(b)).powi(2)).sum();
    10.0 * (255.0 * 255.0 / (error / (made.len() / 4) as f64).max(1e-9)).log10()
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let after = |flag: &str| args.iter().position(|arg| arg == flag).and_then(|at| args.get(at + 1)).cloned();
    let usage = "neural-bench <frames.rgba> <width>x<height> [--side 540[,360]] [--gap 2] [--copy] [--save made.rgba]";
    let (path, size) = (args.first().ok_or(usage)?, args.get(1).and_then(|size| size.split_once('x')).ok_or(usage)?);
    let size: (u32, u32) = (size.0.parse().map_err(fail("width"))?, size.1.parse().map_err(fail("height"))?);
    let tiers: Vec<u32> = after("--side").unwrap_or("540".into()).split(',').map(|side| side.parse().map_err(fail("side"))).collect::<Result<_>>()?;
    let gap: usize = after("--gap").map_or(Ok(2), |gap| gap.parse().map_err(fail("gap")))?;
    let mut save = after("--save").map(std::fs::File::create).transpose().map_err(fail("save"))?;
    let copy = args.iter().any(|arg| arg == "--copy");
    let bytes = std::fs::read(path).map_err(fail("frames"))?;
    let length = (size.0 * size.1 * 4) as usize;
    let frames: Vec<&[u8]> = bytes.chunks_exact(length).collect();

    let network = Network::open(&std::env::temp_dir().join("neural-bench.cache"))?;
    // SAFETY: the loader and every picture live until the program ends.
    let (desk, inputs, output, mut card) = unsafe {
        let entry = Box::leak(Box::new(ash::Entry::load().map_err(fail("no Vulkan"))?));
        let (instance, device) = Card::device(entry, &network);
        let desk = Desk::new(&instance, &device, &network, size)?;
        let physical = network.handles.physical;
        let inputs = (0..INPUTS).map(|_| desk.picture(&instance, physical, vk::ImageUsageFlags::SAMPLED)).collect::<Result<Vec<_>>>()?;
        let output = desk.picture(&instance, physical, if copy { vk::ImageUsageFlags::TRANSFER_DST } else { vk::ImageUsageFlags::STORAGE })?;
        let mut card = Card::new(&instance, device, network, size, &tiers, inputs.clone(), vec![output], !copy, false)?;
        card.warm(tiers.len() - 1)?;
        (desk, inputs, output, card)
    };

    let (mut in_seconds, mut out_seconds, mut close, mut drawn) = (0.0, 0.0, 0.0, 0);
    for (number, at) in (0..frames.len()).step_by(gap).enumerate() {
        desk.put(inputs[number % INPUTS], frames[at])?;
        let started = Instant::now();
        // Every tier in turn, so that a change of tier is tried too.
        let cut = card.push(number % INPUTS, number == 0, number / 3 % tiers.len())?;
        in_seconds += started.elapsed().as_secs_f64();
        if cut {
            println!("frame {at} starts another shot");
        }
        for k in 1..if number == 0 { 1 } else { gap } {
            let started = Instant::now();
            card.draw(0, k as f32 / gap as f32)?;
            out_seconds += started.elapsed().as_secs_f64();
            let made = desk.get(output, length)?;
            close += psnr(&made, frames[at - gap + k]);
            drawn += 1;
            if let Some(file) = &mut save {
                file.write_all(&made).map_err(fail("save"))?;
            }
        }
    }
    let sources = frames.len().div_ceil(gap);
    println!(
        "{sources} source frames, {:.2} ms each; {drawn} drawn, {:.2} ms each; {:.2} dB",
        in_seconds * 1000.0 / sources as f64,
        out_seconds * 1000.0 / drawn as f64,
        close / drawn as f64
    );
    Ok(())
}

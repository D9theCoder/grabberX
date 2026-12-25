//! A proof and a stopwatch for the phone: runs the plan of `plan.rs` on Vulkan, with shaders already translated to
//! SPIR-V by `translate/translate.cpp`. It runs on the PC too, to compare its frames with Direct3D's.
//!
//! `lsfg-vk-bench --spv DIR --in frames.rgba --size WxH [--out out.rgba] [--lsfg 3.1|4] [--flow-scale F]
//!  [--performance] [--t 0.5[,...]] [--loops N]`: for each pair of source frames it draws one frame per `t`.

#[path = "../plan.rs"]
mod plan;
// The bench ends without freeing what it made.
#[allow(dead_code)]
#[path = "../vulkan.rs"]
mod vulkan;

use std::io::Write as _;
use std::path::PathBuf;
use std::time::Instant;

use ash::vk;
use plan::{Buffer, Plan, Quality, Version};
use vulkan::{Gpu, Network, Result, fail, layers, whole};

struct Args {
    spv: PathBuf,
    input: PathBuf,
    output: Option<PathBuf>,
    size: (u32, u32),
    quality: Quality,
    times: Vec<f32>,
    loops: usize,
}

fn parse_args() -> Result<Args> {
    let mut values = std::env::args().skip(1);
    let (mut spv, mut input, mut output, mut size, mut loops) = (None, None, None, None, 1);
    let mut quality = Quality { version: Version::Lsfg31, flow_scale: 0.5, performance: false, hdr: false, first_iteration: false };
    let mut times = vec![0.5];
    while let Some(flag) = values.next() {
        if flag == "--performance" {
            quality.performance = true;
            continue;
        }
        let value = values.next().ok_or_else(|| format!("{flag} needs a value"))?;
        let bad = || format!("bad {flag}");
        match flag.as_str() {
            "--spv" => spv = Some(PathBuf::from(value)),
            "--in" => input = Some(PathBuf::from(value)),
            "--out" => output = Some(PathBuf::from(value)),
            "--size" => {
                let (w, h) = value.split_once('x').ok_or_else(bad)?;
                size = Some((w.parse().map_err(|_| bad())?, h.parse().map_err(|_| bad())?));
            }
            "--lsfg" => quality.version = Version::parse(&value).ok_or_else(bad)?,
            "--flow-scale" => quality.flow_scale = value.parse().map_err(|_| bad())?,
            "--t" => times = value.split(',').map(|t| t.parse().map_err(|_| bad())).collect::<Result<_>>()?,
            "--loops" => loops = value.parse().map_err(|_| bad())?,
            _ => return Err(format!("unknown argument {flag}")),
        }
    }
    Ok(Args {
        spv: spv.ok_or("--spv is required")?,
        input: input.ok_or("--in is required")?,
        output,
        size: size.ok_or("--size is required")?,
        quality,
        times,
        loops,
    })
}

fn run() -> Result<()> {
    let args = parse_args()?;
    let (width, height) = args.size;
    let frame_bytes = (width * height * 4) as usize;
    let data = std::fs::read(&args.input).map_err(fail("cannot read the frames"))?;
    let frames: Vec<&[u8]> = data.chunks_exact(frame_bytes).collect();
    if frames.len() < 2 {
        return Err("need at least two frames".into());
    }
    let plan = Plan::new(width, height, args.quality);
    let (period, first_pushes) = (plan.period(), plan.first_pushes);

    // SAFETY: one thread, every handle made here and used while it lives; the process ends without freeing them.
    unsafe {
        let entry = ash::Entry::load().map_err(fail("no Vulkan"))?;
        let app = vk::ApplicationInfo::default().api_version(vk::API_VERSION_1_3);
        let instance = entry.create_instance(&vk::InstanceCreateInfo::default().application_info(&app), None).map_err(fail("instance"))?;
        let devices = instance.enumerate_physical_devices().map_err(fail("no graphics card"))?;
        let physical = *devices
            .iter()
            .find(|&&d| instance.get_physical_device_properties(d).device_type == vk::PhysicalDeviceType::DISCRETE_GPU)
            .or_else(|| devices.first())
            .ok_or("no graphics card")?;
        let properties = instance.get_physical_device_properties(physical);
        let family = instance
            .get_physical_device_queue_family_properties(physical)
            .iter()
            .position(|f| f.queue_flags.contains(vk::QueueFlags::COMPUTE) && f.timestamp_valid_bits > 0)
            .ok_or("no compute queue")? as u32;
        let (device, null_descriptors) = vulkan::open_device(&instance, physical, family, &[], true)?;
        let queue = device.get_device_queue(family, 0);
        let gpu = Gpu { device: device.clone(), memory: instance.get_physical_device_memory_properties(physical) };
        eprintln!("vulkan: {} (nullDescriptor {null_descriptors})", properties.device_name_as_c_str().unwrap_or(c"?").to_string_lossy());

        let compile_started = Instant::now();
        let mut net = Network::new(plan);
        net.build(&gpu, args.quality, null_descriptors, vk::PipelineCache::null(), &|id| {
            let code = std::fs::read(args.spv.join(format!("{id}.spv"))).map_err(fail("cannot read a shader"))?;
            ash::util::read_spv(&mut std::io::Cursor::new(code)).map_err(fail("bad SPIR-V"))
        })?;
        eprintln!("vulkan: shaders built in {:.0} ms", compile_started.elapsed().as_secs_f64() * 1000.0);

        // Cached memory is far quicker to read back.
        let cached = vk::MemoryPropertyFlags::HOST_CACHED;
        let upload = gpu.host_buffer(frame_bytes as u64, vk::BufferUsageFlags::TRANSFER_SRC, cached)?;
        let download = gpu.host_buffer(frame_bytes as u64, vk::BufferUsageFlags::TRANSFER_DST, cached)?;
        let queries = device
            .create_query_pool(&vk::QueryPoolCreateInfo::default().query_type(vk::QueryType::TIMESTAMP).query_count(2), None)
            .map_err(fail("timestamps"))?;
        let command_pool = device.create_command_pool(&vk::CommandPoolCreateInfo::default().queue_family_index(family), None).map_err(fail("commands"))?;
        let record = |body: &dyn Fn(vk::CommandBuffer)| -> Result<vk::CommandBuffer> {
            let commands = device
                .allocate_command_buffers(&vk::CommandBufferAllocateInfo::default().command_pool(command_pool).command_buffer_count(1))
                .map_err(fail("commands"))?[0];
            device.begin_command_buffer(commands, &vk::CommandBufferBeginInfo::default()).map_err(fail("record"))?;
            body(commands);
            device.end_command_buffer(commands).map_err(fail("record"))?;
            Ok(commands)
        };
        let timed = |commands: vk::CommandBuffer, body: &dyn Fn()| {
            device.cmd_reset_query_pool(commands, queries, 0, 2);
            device.cmd_write_timestamp(commands, vk::PipelineStageFlags::TOP_OF_PIPE, queries, 0);
            body();
            device.cmd_write_timestamp(commands, vk::PipelineStageFlags::BOTTOM_OF_PIPE, queries, 1);
        };
        let mut source = Vec::new();
        let mut between = Vec::new();
        for turn in 0..period as usize {
            source.push(record(&|commands| timed(commands, &|| net.record_source(&gpu, commands, turn)))?);
            between.push(record(&|commands| timed(commands, &|| net.record_between(&gpu, commands, turn)))?);
        }

        // Every texture stays in the general layout; the constant ones start out black.
        let prepare = record(&|commands| {
            for image in net.all_images() {
                let barrier = [vk::ImageMemoryBarrier::default()
                    .image(image)
                    .old_layout(vk::ImageLayout::UNDEFINED)
                    .new_layout(vk::ImageLayout::GENERAL)
                    .dst_access_mask(vk::AccessFlags::TRANSFER_WRITE)
                    .subresource_range(whole())];
                device.cmd_pipeline_barrier(commands, vk::PipelineStageFlags::TOP_OF_PIPE, vk::PipelineStageFlags::TRANSFER, vk::DependencyFlags::empty(), &[], &[], &barrier);
                device.cmd_clear_color_image(commands, image, vk::ImageLayout::GENERAL, &vk::ClearColorValue::default(), &[whole()]);
            }
        })?;
        let clear_state = record(&|commands| net.record_clear_state(&gpu, commands))?;
        let region = [vk::BufferImageCopy::default()
            .image_subresource(layers())
            .image_extent(vk::Extent3D { width, height, depth: 1 })];
        let mut uploads = Vec::new();
        for input in net.plan.inputs {
            uploads.push(record(&|commands| {
                device.cmd_copy_buffer_to_image(commands, upload.buffer, net.images[input].image, vk::ImageLayout::GENERAL, &region);
                gpu.barrier(commands);
            })?);
        }
        let read = record(&|commands| {
            gpu.barrier(commands);
            device.cmd_copy_image_to_buffer(commands, net.images[net.plan.output].image, vk::ImageLayout::GENERAL, download.buffer, &region);
        })?;

        let fence = device.create_fence(&vk::FenceCreateInfo::default(), None).map_err(fail("fence"))?;
        let submit = |commands: vk::CommandBuffer| -> Result<()> {
            let list = [commands];
            device.queue_submit(queue, &[vk::SubmitInfo::default().command_buffers(&list)], fence).map_err(fail("submit"))?;
            device.wait_for_fences(&[fence], true, 10_000_000_000).map_err(fail("the card stopped answering"))?;
            device.reset_fences(&[fence]).map_err(fail("fence"))
        };
        let elapsed = || -> Result<f64> {
            let mut ticks = [0u64; 2];
            device
                .get_query_pool_results(queries, 0, &mut ticks, vk::QueryResultFlags::TYPE_64 | vk::QueryResultFlags::WAIT)
                .map_err(fail("timestamps"))?;
            Ok((ticks[1] - ticks[0]) as f64 * f64::from(properties.limits.timestamp_period) / 1e6)
        };
        submit(prepare)?;

        let mut output = match &args.output {
            Some(path) => Some(std::io::BufWriter::new(std::fs::File::create(path).map_err(fail("cannot write"))?)),
            None => None,
        };
        let mut count = 0u64;
        let push = |frame: &[u8], count: &mut u64| -> Result<f64> {
            std::ptr::copy_nonoverlapping(frame.as_ptr(), upload.at.cast::<u8>(), frame_bytes);
            submit(uploads[(*count % 2) as usize])?;
            submit(source[(*count % period) as usize])?;
            *count += 1;
            elapsed()
        };
        for _ in 0..first_pushes {
            push(frames[0], &mut count)?;
        }
        submit(clear_state)?;
        let (mut in_ms, mut out_ms) = (Vec::new(), Vec::new());
        let started = Instant::now();
        for turn in 0..args.loops {
            for &frame in &frames[1..] {
                in_ms.push(push(frame, &mut count)?);
                for &t in &args.times {
                    for buffer in [Buffer::Plain, Buffer::FirstGamma, Buffer::FirstDelta] {
                        std::ptr::write_unaligned(net.constants[&(buffer as u8)].at.cast(), args.quality.constants(buffer, t));
                    }
                    submit(between[((count - 1) % period) as usize])?;
                    out_ms.push(elapsed()?);
                    // Reading back is only for checking; the phone's player keeps the frame on the card.
                    if turn == 0 && let Some(file) = output.as_mut() {
                        submit(read)?;
                        file.write_all(std::slice::from_raw_parts(download.at.cast::<u8>(), frame_bytes)).map_err(fail("cannot write"))?;
                    }
                }
            }
        }
        let wall = started.elapsed().as_secs_f64();
        // Thirds, to see whether a hot phone slows down.
        let mean = |list: &[f64]| list.iter().sum::<f64>() / list.len().max(1) as f64;
        let third = out_ms.len() / 3;
        println!(
            "card ms: {:.2} per source frame, {:.2} per drawn frame (first third {:.2}, last third {:.2}); {} drawn in {wall:.1} s",
            mean(&in_ms),
            mean(&out_ms),
            mean(&out_ms[..third.max(1).min(out_ms.len())]),
            mean(&out_ms[out_ms.len() - third.max(1).min(out_ms.len())..]),
            out_ms.len(),
        );
    }
    Ok(())
}

fn main() {
    if let Err(error) = run() {
        eprintln!("vulkan: {error}");
        std::process::exit(1);
    }
}

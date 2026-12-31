//! A proof and a stopwatch for the phone: runs the plan of `plan.rs` on Vulkan, with shaders already translated to
//! SPIR-V by `translate/translate.cpp`. It runs on the PC too, to compare its frames with Direct3D's.
//!
//! `lsfg-vk-bench --spv DIR --in frames.rgba --size WxH [--out out.rgba] [--lsfg 3.1|4] [--flow-scale F]
//!  [--performance] [--t 0.5[,...]] [--loops N] [--shared] [--tiers 0.5[p][,...] --switch-every N]`: for each pair of
//! source frames it draws one frame per `t`. With `--shared` it reads and draws into pictures of its own instead of the
//! network's, as the phone does. `--tiers` adds lighter tiers beside the one asked for, and `--switch-every` goes on to the
//! next of them after every N source frames.

#[path = "../frames.rs"]
mod frames;
#[path = "../plan.rs"]
mod plan;
#[path = "../probe.rs"]
mod probe;
#[path = "../schedule.rs"]
mod schedule;
// The bench ends without freeing what it made.
#[allow(dead_code)]
#[path = "../vulkan.rs"]
mod vulkan;

use std::io::Write as _;
use std::path::PathBuf;
use std::time::Instant;

use ash::vk;
use frames::{Frames, Rhythm};
use plan::{Format, Plan, Quality, Texture, Version};
use vulkan::{Between, Gpu, Images, Kernels, Network, Result, fail, layers};

/// As many as the phone has.
const INPUTS: usize = 5;
const OUTPUTS: usize = 3;

struct Args {
    spv: PathBuf,
    input: PathBuf,
    output: Option<PathBuf>,
    size: (u32, u32),
    quality: Quality,
    tiers: Vec<(f32, bool)>,
    switch_every: usize,
    shared: bool,
    times: Vec<f32>,
    loops: usize,
}

fn parse_args() -> Result<Args> {
    let mut values = std::env::args().skip(1);
    let (mut spv, mut input, mut output, mut size, mut loops) = (None, None, None, None, 1);
    let mut quality = Quality { version: Version::Lsfg31, flow_scale: 0.5, performance: false, hdr: false, first_iteration: false };
    let (mut tiers, mut switch_every, mut shared) = (Vec::new(), 0, false);
    let mut times = vec![0.5];
    while let Some(flag) = values.next() {
        match flag.as_str() {
            "--performance" => {
                quality.performance = true;
                continue;
            }
            "--shared" => {
                shared = true;
                continue;
            }
            _ => {}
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
            "--tiers" => {
                let tier = |text: &str| Ok((text.trim_end_matches('p').parse().map_err(|_| bad())?, text.ends_with('p')));
                tiers = value.split(',').map(tier).collect::<Result<_>>()?;
            }
            "--switch-every" => switch_every = value.parse().map_err(|_| bad())?,
            "--t" => times = value.split(',').map(|t| t.parse().map_err(|_| bad())).collect::<Result<_>>()?,
            "--loops" => loops = value.parse().map_err(|_| bad())?,
            _ => return Err(format!("unknown argument {flag}")),
        }
    }
    if !tiers.is_empty() && !shared {
        return Err("--tiers needs --shared: a new tier reads the last frame again".into());
    }
    Ok(Args {
        spv: spv.ok_or("--spv is required")?,
        input: input.ok_or("--in is required")?,
        output,
        size: size.ok_or("--size is required")?,
        quality,
        tiers,
        switch_every,
        shared,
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
    let lighter = args.tiers.iter().map(|&(flow_scale, performance)| Quality { flow_scale, performance, ..args.quality });
    let qualities: Vec<Quality> = [args.quality].into_iter().chain(lighter).collect();

    // SAFETY: one thread, every handle made here and used while it lives; the process ends without freeing them.
    unsafe {
        let entry = ash::Entry::load().map_err(fail("no Vulkan"))?;
        let version = probe::instance_version(&entry)?;
        let app = vk::ApplicationInfo::default().api_version(version);
        let instance = entry.create_instance(&vk::InstanceCreateInfo::default().application_info(&app), None).map_err(fail("instance"))?;
        let devices = instance.enumerate_physical_devices().map_err(fail("no graphics card"))?;
        let physical = *devices
            .iter()
            .find(|&&d| instance.get_physical_device_properties(d).device_type == vk::PhysicalDeviceType::DISCRETE_GPU)
            .or_else(|| devices.first())
            .ok_or("no graphics card")?;
        let properties = instance.get_physical_device_properties(physical);
        let mut families = instance.get_physical_device_queue_family_properties(physical);
        // Without timestamps there is nothing to tell the time by.
        families.iter_mut().filter(|family| family.timestamp_valid_bits == 0).for_each(|family| family.queue_count = 0);
        let family = probe::queue_family(&families, vk::QueueFlags::COMPUTE).ok_or("no compute queue")?;
        let gpu = Gpu::new(&instance, physical, probe::open(&instance, version, physical, family, &[])?)?;
        let device = gpu.device.clone();
        let queue = device.get_device_queue(family, 0);
        eprintln!("vulkan: {} (nullDescriptor {})", properties.device_name_as_c_str().unwrap_or(c"?").to_string_lossy(), gpu.null_descriptors);

        let compile_started = Instant::now();
        let mut networks: Vec<Network> = qualities.iter().map(|&quality| Network::new(Plan::new(width, height, quality), quality)).collect();
        let mut kernels = Kernels::default();
        let plans: Vec<_> = networks.iter().zip(&qualities).map(|(net, &quality)| (&net.plan, quality)).collect();
        kernels.build(&gpu, &plans, vk::PipelineCache::null(), &|id| {
            let code = std::fs::read(args.spv.join(format!("{id}.spv"))).map_err(fail("cannot read a shader"))?;
            ash::util::read_spv(&mut std::io::Cursor::new(code)).map_err(fail("bad SPIR-V"))
        })?;
        let mut pictures = Images::default();
        if args.shared {
            gpu.add_images(&mut pictures, [Texture { width, height, format: Format::Rgba8 }; INPUTS + OUTPUTS])?;
        }
        let views: Vec<_> = pictures.list.iter().map(|picture| picture.view).collect();
        for net in &mut networks {
            net.build(&gpu, &kernels, args.shared.then(|| views.split_at(INPUTS)))?;
        }
        eprintln!("vulkan: shaders built in {:.0} ms", compile_started.elapsed().as_secs_f64() * 1000.0);

        // Cached memory is far quicker to read back.
        let cached = vk::MemoryPropertyFlags::HOST_CACHED;
        let upload = gpu.host_buffer(frame_bytes as u64, vk::BufferUsageFlags::TRANSFER_SRC, cached)?;
        let download = gpu.host_buffer(frame_bytes as u64, vk::BufferUsageFlags::TRANSFER_DST, cached)?;
        let queries =
            device.create_query_pool(&vk::QueryPoolCreateInfo::default().query_type(vk::QueryType::TIMESTAMP).query_count(2), None).map_err(fail("timestamps"))?;
        let info = vk::CommandPoolCreateInfo::default().queue_family_index(family).flags(vk::CommandPoolCreateFlags::RESET_COMMAND_BUFFER);
        let command_pool = device.create_command_pool(&info, None).map_err(fail("commands"))?;
        let info = vk::CommandBufferAllocateInfo::default().command_pool(command_pool).command_buffer_count(1);
        let command = device.allocate_command_buffers(&info).map_err(fail("commands"))?[0];
        let fence = device.create_fence(&vk::FenceCreateInfo::default(), None).map_err(fail("fence"))?;
        let submit = |body: &dyn Fn()| -> Result<()> {
            let once = vk::CommandBufferBeginInfo::default().flags(vk::CommandBufferUsageFlags::ONE_TIME_SUBMIT);
            device.begin_command_buffer(command, &once).map_err(fail("record"))?;
            body();
            device.end_command_buffer(command).map_err(fail("record"))?;
            device.queue_submit(queue, &[vk::SubmitInfo::default().command_buffers(&[command])], fence).map_err(fail("submit"))?;
            device.wait_for_fences(&[fence], true, 10_000_000_000).map_err(fail("the card stopped answering"))?;
            device.reset_fences(&[fence]).map_err(fail("fence"))
        };
        let timed = |body: &dyn Fn()| -> Result<f64> {
            submit(&|| {
                device.cmd_reset_query_pool(command, queries, 0, 2);
                device.cmd_write_timestamp(command, vk::PipelineStageFlags::TOP_OF_PIPE, queries, 0);
                body();
                device.cmd_write_timestamp(command, vk::PipelineStageFlags::BOTTOM_OF_PIPE, queries, 1);
            })?;
            let mut ticks = [0u64; 2];
            let flags = vk::QueryResultFlags::TYPE_64 | vk::QueryResultFlags::WAIT;
            device.get_query_pool_results(queries, 0, &mut ticks, flags).map_err(fail("timestamps"))?;
            Ok((ticks[1] - ticks[0]) as f64 * f64::from(properties.limits.timestamp_period) / 1e6)
        };
        let region = [vk::BufferImageCopy::default().image_subresource(layers()).image_extent(vk::Extent3D { width, height, depth: 1 })];
        let all: Vec<_> = networks.iter().flat_map(Network::all_images).chain(kernels.images()).chain(pictures.list.iter().map(|picture| picture.image)).collect();
        submit(&|| gpu.record_black(command, &all))?;

        let mut output = match &args.output {
            Some(path) => Some(std::io::BufWriter::new(std::fs::File::create(path).map_err(fail("cannot write"))?)),
            None => None,
        };
        let mut seen = Frames::new(networks.iter().map(|net| Rhythm { period: net.plan.period(), first_pushes: net.plan.first_pushes }).collect());
        let mut count = 0;
        let mut push = |seen: &mut Frames, frame: &[u8], prime: bool| -> Result<f64> {
            std::ptr::copy_nonoverlapping(frame.as_ptr(), upload.at.cast::<u8>(), frame_bytes);
            let slot = count % INPUTS;
            let feed = seen.push(slot, prime);
            count += 1;
            let net = &networks[feed.tier];
            let mut spent = 0.0;
            for run in &feed.runs {
                // A network with textures of its own is given a first frame again for each run. A shared picture stays, and
                // a run for a tier that was away reads the one before.
                if !args.shared || run.slot == slot {
                    let into = if args.shared { pictures.list[slot].image } else { net.images[net.plan.inputs[run.turn % 2]].image };
                    submit(&|| {
                        gpu.settle(command);
                        device.cmd_copy_buffer_to_image(command, upload.buffer, into, vk::ImageLayout::GENERAL, &region);
                    })?;
                }
                spent += timed(&|| {
                    net.record_source(&gpu, &kernels, command, run.turn, run.slot);
                    if run.clears {
                        net.record_clear_state(&gpu, command);
                    }
                })?;
            }
            Ok(spent)
        };
        push(&mut seen, frames[0], true)?;
        let (mut in_ms, mut out_ms) = (Vec::new(), Vec::new());
        let started = Instant::now();
        let mut fed = 0;
        for turn in 0..args.loops {
            for &frame in &frames[1..] {
                if args.switch_every > 0 && fed > 0 && fed % args.switch_every == 0 {
                    seen.select(fed / args.switch_every % networks.len());
                }
                fed += 1;
                in_ms.push(push(&mut seen, frame, false)?);
                let pair = seen.pair().ok_or("no frames")?;
                let net = &networks[pair.tier];
                for (at, &t) in args.times.iter().enumerate() {
                    let into = at % OUTPUTS;
                    let shared = args.shared.then(|| Between { previous: views[pair.previous], newest: views[pair.newest], output: into });
                    let target = if args.shared { pictures.list[INPUTS + into].image } else { net.images[net.plan.output].image };
                    out_ms.push(timed(&|| {
                        net.record_time(&gpu, command, t);
                        net.record_between(&gpu, &kernels, command, pair.turn, shared);
                    })?);
                    // Reading back is only for checking; the phone's player keeps the frame on the card.
                    if turn == 0
                        && let Some(file) = output.as_mut()
                    {
                        submit(&|| {
                            gpu.settle(command);
                            device.cmd_copy_image_to_buffer(command, target, vk::ImageLayout::GENERAL, download.buffer, &region);
                        })?;
                        file.write_all(std::slice::from_raw_parts(download.at.cast::<u8>(), frame_bytes)).map_err(fail("cannot write"))?;
                    }
                }
            }
        }
        let wall = started.elapsed().as_secs_f64();
        // Thirds, to see whether a hot phone slows down.
        let mean = |list: &[f64]| list.iter().sum::<f64>() / list.len().max(1) as f64;
        let third = (out_ms.len() / 3).max(1).min(out_ms.len());
        println!(
            "card ms: {:.2} per source frame, {:.2} per drawn frame (first third {:.2}, last third {:.2}); {} drawn in {wall:.1} s",
            mean(&in_ms),
            mean(&out_ms),
            mean(&out_ms[..third]),
            mean(&out_ms[out_ms.len() - third..]),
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

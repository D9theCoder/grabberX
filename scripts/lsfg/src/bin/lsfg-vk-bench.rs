//! A proof and a stopwatch for the phone: runs the plan of `plan.rs` on Vulkan, with shaders already translated to
//! SPIR-V by `translate/translate.cpp`. It runs on the PC too, to compare its frames with Direct3D's.
//!
//! `lsfg-vk-bench --spv DIR --in frames.rgba --size WxH [--out out.rgba] [--flow-scale F] [--performance]
//!  [--t 0.5[,...]] [--loops N]`: for each pair of source frames it draws one frame per `t`.

#[path = "../plan.rs"]
mod plan;

use std::collections::HashMap;
use std::ffi::{CStr, c_void};
use std::io::Write as _;
use std::path::PathBuf;
use std::time::Instant;

use ash::vk;
use plan::{Buffer, Format, PERIOD, Plan, Quality, Sampler, Step, shaders};

type Result<T> = std::result::Result<T, String>;

fn fail<E: std::fmt::Debug>(what: &'static str) -> impl Fn(E) -> String {
    move |error| format!("{what}: {error:?}")
}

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
    let mut quality = Quality { flow_scale: 0.5, performance: false, hdr: false, first_iteration: false };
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

struct Memory {
    types: vk::PhysicalDeviceMemoryProperties,
}

impl Memory {
    fn pick(&self, allowed: u32, wanted: vk::MemoryPropertyFlags) -> Result<u32> {
        (0..self.types.memory_type_count)
            .find(|&i| allowed & (1 << i) != 0 && self.types.memory_types[i as usize].property_flags.contains(wanted))
            .ok_or_else(|| "no suitable memory".into())
    }
}

struct HostBuffer {
    buffer: vk::Buffer,
    at: *mut c_void,
}

struct Image {
    image: vk::Image,
    view: vk::ImageView,
}

struct Vk {
    device: ash::Device,
    memory: Memory,
}

impl Vk {
    unsafe fn host_buffer(&self, size: u64, usage: vk::BufferUsageFlags) -> Result<HostBuffer> {
        unsafe {
            let buffer = self.device.create_buffer(&vk::BufferCreateInfo::default().size(size).usage(usage), None).map_err(fail("buffer"))?;
            let needs = self.device.get_buffer_memory_requirements(buffer);
            let cached = vk::MemoryPropertyFlags::HOST_VISIBLE | vk::MemoryPropertyFlags::HOST_COHERENT | vk::MemoryPropertyFlags::HOST_CACHED;
            let plain = vk::MemoryPropertyFlags::HOST_VISIBLE | vk::MemoryPropertyFlags::HOST_COHERENT;
            // Cached memory is far quicker to read back.
            let kind = self.memory.pick(needs.memory_type_bits, cached).or_else(|_| self.memory.pick(needs.memory_type_bits, plain))?;
            let memory = self
                .device
                .allocate_memory(&vk::MemoryAllocateInfo::default().allocation_size(needs.size).memory_type_index(kind), None)
                .map_err(fail("buffer memory"))?;
            self.device.bind_buffer_memory(buffer, memory, 0).map_err(fail("bind buffer"))?;
            let at = self.device.map_memory(memory, 0, vk::WHOLE_SIZE, vk::MemoryMapFlags::empty()).map_err(fail("map"))?;
            Ok(HostBuffer { buffer, at })
        }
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
            let kind = self.memory.pick(needs.memory_type_bits, vk::MemoryPropertyFlags::DEVICE_LOCAL)?;
            let memory = self
                .device
                .allocate_memory(&vk::MemoryAllocateInfo::default().allocation_size(needs.size).memory_type_index(kind), None)
                .map_err(fail("image memory"))?;
            self.device.bind_image_memory(image, memory, 0).map_err(fail("bind image"))?;
            let view = vk::ImageViewCreateInfo::default().image(image).view_type(vk::ImageViewType::TYPE_2D).format(format).subresource_range(whole());
            let view = self.device.create_image_view(&view, None).map_err(fail("image view"))?;
            Ok(Image { image, view })
        }
    }

    unsafe fn barrier(&self, commands: vk::CommandBuffer) {
        let barrier = [vk::MemoryBarrier::default()
            .src_access_mask(vk::AccessFlags::MEMORY_WRITE)
            .dst_access_mask(vk::AccessFlags::MEMORY_READ | vk::AccessFlags::MEMORY_WRITE)];
        unsafe {
            self.device.cmd_pipeline_barrier(commands, vk::PipelineStageFlags::ALL_COMMANDS, vk::PipelineStageFlags::ALL_COMMANDS, vk::DependencyFlags::empty(), &barrier, &[], &[]);
        }
    }
}

fn whole() -> vk::ImageSubresourceRange {
    vk::ImageSubresourceRange::default().aspect_mask(vk::ImageAspectFlags::COLOR).level_count(1).layer_count(1)
}

struct Built {
    layout: vk::PipelineLayout,
    set_layout: vk::DescriptorSetLayout,
    pipeline: vk::Pipeline,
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
        let has = |name: &CStr| {
            instance
                .enumerate_device_extension_properties(physical)
                .is_ok_and(|list| list.iter().any(|e| e.extension_name_as_c_str() == Ok(name)))
        };
        let robust = has(ash::ext::robustness2::NAME);
        // Ask for whatever the card has.
        let mut v11 = vk::PhysicalDeviceVulkan11Features::default();
        let mut v12 = vk::PhysicalDeviceVulkan12Features::default();
        let mut v13 = vk::PhysicalDeviceVulkan13Features::default();
        let mut nulls = vk::PhysicalDeviceRobustness2FeaturesEXT::default();
        let mut features = vk::PhysicalDeviceFeatures2::default().push_next(&mut v11).push_next(&mut v12).push_next(&mut v13);
        if robust {
            features = features.push_next(&mut nulls);
        }
        instance.get_physical_device_features2(physical, &mut features);
        features.features.robust_buffer_access = vk::FALSE;
        let priority = [1.0];
        let queues = [vk::DeviceQueueCreateInfo::default().queue_family_index(family).queue_priorities(&priority)];
        let extensions = if robust { vec![ash::ext::robustness2::NAME.as_ptr()] } else { Vec::new() };
        let info = vk::DeviceCreateInfo::default().queue_create_infos(&queues).enabled_extension_names(&extensions).push_next(&mut features);
        let device = instance.create_device(physical, &info, None).map_err(fail("device"))?;
        let null_descriptors = robust && nulls.null_descriptor == vk::TRUE;
        let queue = device.get_device_queue(family, 0);
        let vk_ = Vk { device: device.clone(), memory: Memory { types: instance.get_physical_device_memory_properties(physical) } };
        eprintln!("vulkan: {} (nullDescriptor {null_descriptors})", properties.device_name_as_c_str().unwrap_or(c"?").to_string_lossy());

        // Samplers.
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
        let black = sampler(vk::SamplerAddressMode::CLAMP_TO_BORDER, vk::BorderColor::FLOAT_TRANSPARENT_BLACK)?;
        let white = sampler(vk::SamplerAddressMode::CLAMP_TO_BORDER, vk::BorderColor::FLOAT_OPAQUE_WHITE)?;
        let clamp = sampler(vk::SamplerAddressMode::CLAMP_TO_EDGE, vk::BorderColor::FLOAT_TRANSPARENT_BLACK)?;

        // Textures.
        let mut images = Vec::new();
        for texture in &plan.textures {
            let format = match texture.format {
                Format::Rgba8 => vk::Format::R8G8B8A8_UNORM,
                Format::R8 => vk::Format::R8_UNORM,
                Format::Rgba16F => vk::Format::R16G16B16A16_SFLOAT,
            };
            images.push(vk_.image(texture.width, texture.height, format)?);
        }
        let empty = vk_.image(1, 1, vk::Format::R8G8B8A8_UNORM)?;

        // Constant buffers.
        let size = size_of::<plan::Constants>() as u64;
        let mut constants = HashMap::new();
        for buffer in [Buffer::Still, Buffer::Middle, Buffer::Plain, Buffer::FirstGamma, Buffer::FirstDelta] {
            let made = vk_.host_buffer(size, vk::BufferUsageFlags::UNIFORM_BUFFER)?;
            std::ptr::write_unaligned(made.at.cast(), args.quality.constants(buffer, 0.5));
            constants.insert(buffer as u8, made);
        }

        // One pipeline per shader, with the bindings the translator gives them.
        let used: Vec<&Step> = plan.source.iter().chain(&plan.between).flatten().collect();
        let ids: Vec<u32> = shaders(args.quality.performance).map(|(id, _)| id).collect();
        let mut built: HashMap<usize, Built> = HashMap::new();
        let compile_started = Instant::now();
        for step in &used {
            if built.contains_key(&step.shader) {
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
            let code = std::fs::read(args.spv.join(format!("{id}.spv"))).map_err(fail("cannot read a shader"))?;
            let code = ash::util::read_spv(&mut std::io::Cursor::new(code)).map_err(fail("bad SPIR-V"))?;
            let module = device.create_shader_module(&vk::ShaderModuleCreateInfo::default().code(&code), None).map_err(fail("shader module"))?;
            let stage = vk::PipelineShaderStageCreateInfo::default().stage(vk::ShaderStageFlags::COMPUTE).module(module).name(c"main");
            let info = [vk::ComputePipelineCreateInfo::default().stage(stage).layout(layout)];
            let pipeline = device
                .create_compute_pipelines(vk::PipelineCache::null(), &info, None)
                .map_err(|(_, error)| format!("the graphics card refused shader {id}: {error:?}"))?[0];
            built.insert(step.shader, Built { layout, set_layout, pipeline });
        }
        eprintln!("vulkan: {} shaders built in {:.0} ms", built.len(), compile_started.elapsed().as_secs_f64() * 1000.0);

        // Descriptor sets, one per step.
        let count = used.len() as u32;
        let sizes = [
            vk::DescriptorPoolSize { ty: vk::DescriptorType::UNIFORM_BUFFER, descriptor_count: count },
            vk::DescriptorPoolSize { ty: vk::DescriptorType::SAMPLER, descriptor_count: count * 2 },
            vk::DescriptorPoolSize { ty: vk::DescriptorType::SAMPLED_IMAGE, descriptor_count: count * 12 },
            vk::DescriptorPoolSize { ty: vk::DescriptorType::STORAGE_IMAGE, descriptor_count: count * 8 },
        ];
        let pool = device
            .create_descriptor_pool(&vk::DescriptorPoolCreateInfo::default().max_sets(count).pool_sizes(&sizes), None)
            .map_err(fail("descriptor pool"))?;
        let set_for = |step: &Step| -> Result<vk::DescriptorSet> {
            let layouts = [built[&step.shader].set_layout];
            let set = device
                .allocate_descriptor_sets(&vk::DescriptorSetAllocateInfo::default().descriptor_pool(pool).set_layouts(&layouts))
                .map_err(fail("descriptor set"))?[0];
            let write = |binding: u32, kind| vk::WriteDescriptorSet::default().dst_set(set).dst_binding(binding).descriptor_type(kind);
            if let Some(buffer) = step.buffer {
                let info = [vk::DescriptorBufferInfo { buffer: constants[&(buffer as u8)].buffer, offset: 0, range: size }];
                device.update_descriptor_sets(&[write(0, vk::DescriptorType::UNIFORM_BUFFER).buffer_info(&info)], &[]);
            }
            for (i, kind) in step.samplers.iter().enumerate() {
                let sampler = match kind {
                    Sampler::Black => black,
                    Sampler::White => white,
                    Sampler::Clamp => clamp,
                };
                let info = [vk::DescriptorImageInfo { sampler, ..Default::default() }];
                device.update_descriptor_sets(&[write(16 + i as u32, vk::DescriptorType::SAMPLER).image_info(&info)], &[]);
            }
            for (i, input) in step.inputs.iter().enumerate() {
                let view = match input {
                    Some(index) => images[*index].view,
                    None if null_descriptors => vk::ImageView::null(),
                    None => empty.view,
                };
                let info = [vk::DescriptorImageInfo { sampler: vk::Sampler::null(), image_view: view, image_layout: vk::ImageLayout::GENERAL }];
                device.update_descriptor_sets(&[write(32 + i as u32, vk::DescriptorType::SAMPLED_IMAGE).image_info(&info)], &[]);
            }
            for (i, &output) in step.outputs.iter().enumerate() {
                let info = [vk::DescriptorImageInfo { sampler: vk::Sampler::null(), image_view: images[output].view, image_layout: vk::ImageLayout::GENERAL }];
                device.update_descriptor_sets(&[write(48 + i as u32, vk::DescriptorType::STORAGE_IMAGE).image_info(&info)], &[]);
            }
            Ok(set)
        };

        let upload = vk_.host_buffer(frame_bytes as u64, vk::BufferUsageFlags::TRANSFER_SRC)?;
        let download = vk_.host_buffer(frame_bytes as u64, vk::BufferUsageFlags::TRANSFER_DST)?;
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
        let dispatch = |commands: vk::CommandBuffer, steps: &[Step], sets: &[vk::DescriptorSet]| {
            device.cmd_reset_query_pool(commands, queries, 0, 2);
            device.cmd_write_timestamp(commands, vk::PipelineStageFlags::TOP_OF_PIPE, queries, 0);
            for (step, &set) in steps.iter().zip(sets) {
                let built = &built[&step.shader];
                vk_.barrier(commands);
                device.cmd_bind_pipeline(commands, vk::PipelineBindPoint::COMPUTE, built.pipeline);
                device.cmd_bind_descriptor_sets(commands, vk::PipelineBindPoint::COMPUTE, built.layout, 0, &[set], &[]);
                device.cmd_dispatch(commands, step.groups.0, step.groups.1, 1);
            }
            device.cmd_write_timestamp(commands, vk::PipelineStageFlags::BOTTOM_OF_PIPE, queries, 1);
        };
        let mut source = Vec::new();
        let mut between = Vec::new();
        for turn in 0..PERIOD as usize {
            let sets = plan.source[turn].iter().map(&set_for).collect::<Result<Vec<_>>>()?;
            source.push(record(&|commands| dispatch(commands, &plan.source[turn], &sets))?);
            let sets = plan.between[turn].iter().map(&set_for).collect::<Result<Vec<_>>>()?;
            between.push(record(&|commands| dispatch(commands, &plan.between[turn], &sets))?);
        }

        // Every texture stays in the general layout; the constant ones start out black.
        let prepare = record(&|commands| {
            for image in images.iter().chain([&empty]) {
                let barrier = [vk::ImageMemoryBarrier::default()
                    .image(image.image)
                    .old_layout(vk::ImageLayout::UNDEFINED)
                    .new_layout(vk::ImageLayout::GENERAL)
                    .dst_access_mask(vk::AccessFlags::TRANSFER_WRITE)
                    .subresource_range(whole())];
                device.cmd_pipeline_barrier(commands, vk::PipelineStageFlags::TOP_OF_PIPE, vk::PipelineStageFlags::TRANSFER, vk::DependencyFlags::empty(), &[], &[], &barrier);
                device.cmd_clear_color_image(commands, image.image, vk::ImageLayout::GENERAL, &vk::ClearColorValue::default(), &[whole()]);
            }
        })?;
        let region = [vk::BufferImageCopy::default()
            .image_subresource(vk::ImageSubresourceLayers::default().aspect_mask(vk::ImageAspectFlags::COLOR).layer_count(1))
            .image_extent(vk::Extent3D { width, height, depth: 1 })];
        let mut uploads = Vec::new();
        for input in plan.inputs {
            uploads.push(record(&|commands| {
                device.cmd_copy_buffer_to_image(commands, upload.buffer, images[input].image, vk::ImageLayout::GENERAL, &region);
                vk_.barrier(commands);
            })?);
        }
        let read = record(&|commands| {
            vk_.barrier(commands);
            device.cmd_copy_image_to_buffer(commands, images[plan.output].image, vk::ImageLayout::GENERAL, download.buffer, &region);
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
            submit(source[(*count % PERIOD) as usize])?;
            *count += 1;
            elapsed()
        };
        // The network looks three frames back, so the first stands in for the ones before it.
        for _ in 0..3 {
            push(frames[0], &mut count)?;
        }
        let (mut in_ms, mut out_ms) = (Vec::new(), Vec::new());
        let started = Instant::now();
        for turn in 0..args.loops {
            for &frame in &frames[1..] {
                in_ms.push(push(frame, &mut count)?);
                for &t in &args.times {
                    for buffer in [Buffer::Plain, Buffer::FirstGamma, Buffer::FirstDelta] {
                        std::ptr::write_unaligned(constants[&(buffer as u8)].at.cast(), args.quality.constants(buffer, t));
                    }
                    submit(between[((count - 1) % PERIOD) as usize])?;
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

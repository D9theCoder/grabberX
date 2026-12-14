//! `grabberx-lsfg`: runs one ffmpeg to decode a video, draws the frames in between with the frame generator in the
//! user's own Lossless Scaling, and hands them to a second ffmpeg whose output is this program's own. It takes the
//! same pipes as `grabberx-smooth`, so raw frames never pass through the app's server.
//!
//! `grabberx-lsfg <flags> -- <ffmpeg> <decode arguments> --encode <encode arguments>`, where `{size}` in the encode
//! arguments becomes the size of the frames drawn.

#![cfg(windows)]

mod convert;
mod cut;
mod dll;
mod gpu;
mod graph;
mod plan;

use std::collections::VecDeque;
use std::ffi::OsString;
use std::io::{PipeReader, PipeWriter, Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::Instant;

use convert::Converter;
use gpu::{Gpu, Result};
use graph::Generator;
use plan::Quality;

/// Frames being drawn while the processor reads an older one, so neither waits for the other.
const IN_FLIGHT: usize = 3;
/// Room for a 1080p frame, so the two ends of a pipe aren't woken for every few kilobytes.
const PIPE_BYTES: u32 = 4 << 20;
/// A position this close to a source frame is that frame.
const SNAP: f64 = 1e-3;

struct Args {
    dll: PathBuf,
    size: (u32, u32),
    rate: (i64, i64),
    out_rate: (i64, i64),
    frames: i64,
    first_input: i64,
    start_output: i64,
    quality: Quality,
    matrix: Option<String>,
    timing: bool,
    adapter: u32,
    /// Waits for the card around each step and says how long it took; slows the run down.
    gpu_time: bool,
    ffmpeg: PathBuf,
    decode: Vec<OsString>,
    encode: Vec<OsString>,
}

fn pair(text: &str, separator: char) -> Option<(i64, i64)> {
    let (a, b) = text.split_once(separator)?;
    let pair = (a.parse().ok()?, b.parse().ok()?);
    (pair.0 > 0 && pair.1 > 0).then_some(pair)
}

fn parse_args() -> Result<Args> {
    let mut values = std::env::args_os().skip(1);
    let (mut dll, mut size, mut rate, mut out_rate, mut frames) = (None, None, None, None, None);
    let (mut first_input, mut start_output, mut matrix, mut timing, mut adapter) = (0, 0, None, false, 0);
    let mut quality = Quality { flow_scale: 0.75, performance: false, hdr: false, first_iteration: false };
    let mut ffmpeg = None;
    let mut gpu_time = false;
    while let Some(flag) = values.next() {
        let flag = flag.into_string().map_err(|_| "an argument isn't text")?;
        match flag.as_str() {
            "--performance" => quality.performance = true,
            "--first-iteration" => quality.first_iteration = true,
            "--hdr" => quality.hdr = true,
            "--timing" => timing = true,
            "--gpu-time" => gpu_time = true,
            "--" => {
                ffmpeg = values.next().map(PathBuf::from);
                break;
            }
            _ => {
                let value = values.next().ok_or_else(|| format!("{flag} needs a value"))?;
                if flag == "--dll" {
                    dll = Some(PathBuf::from(value));
                    continue;
                }
                let value = value.into_string().map_err(|_| "an argument isn't text")?;
                let bad = || format!("bad {flag}");
                match flag.as_str() {
                    "--size" => size = Some(pair(&value, 'x').ok_or_else(bad)?),
                    "--fps" => rate = Some(pair(&value, '/').ok_or_else(bad)?),
                    "--out-fps" => out_rate = Some(pair(&value, '/').ok_or_else(bad)?),
                    "--frames" => frames = Some(value.parse().map_err(|_| bad())?),
                    "--first-input" => first_input = value.parse().map_err(|_| bad())?,
                    "--start-output" => start_output = value.parse().map_err(|_| bad())?,
                    "--flow-scale" => {
                        quality.flow_scale = value.parse().ok().filter(|scale| (0.25..=1.0).contains(scale)).ok_or_else(bad)?;
                    }
                    "--matrix" => matrix = Some(value),
                    "--gpu" => adapter = value.parse().map_err(|_| bad())?,
                    _ => return Err(format!("unknown argument {flag}")),
                }
            }
        }
    }
    let mut decode: Vec<OsString> = values.collect();
    let split = decode.iter().position(|value| value == "--encode").ok_or("--encode is required")?;
    let encode = decode.split_off(split).split_off(1);
    let (width, height) = size.ok_or("--size WxH is required")?;
    if !(64..=7680).contains(&width) || !(64..=7680).contains(&height) {
        return Err("the frame size is out of range".into());
    }
    Ok(Args {
        dll: dll.ok_or("--dll is required")?,
        size: (width as u32, height as u32),
        rate: rate.ok_or("--fps N/D is required")?,
        out_rate: out_rate.ok_or("--out-fps N/D is required")?,
        frames: frames.ok_or("--frames is required")?,
        first_input,
        start_output,
        quality,
        matrix,
        timing,
        adapter,
        gpu_time,
        ffmpeg: ffmpeg.ok_or("-- FFMPEG is required")?,
        decode,
        encode,
    })
}

fn pipe() -> std::io::Result<(PipeReader, PipeWriter)> {
    use std::os::windows::io::{FromRawHandle as _, OwnedHandle, RawHandle};

    unsafe extern "system" {
        fn CreatePipe(read: *mut RawHandle, write: *mut RawHandle, attributes: *const u8, size: u32) -> i32;
    }
    let (mut read, mut write) = (std::ptr::null_mut(), std::ptr::null_mut());
    // SAFETY: CreatePipe fills both handles when it succeeds, and each is owned once.
    unsafe {
        if CreatePipe(&mut read, &mut write, std::ptr::null(), PIPE_BYTES) == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok((OwnedHandle::from_raw_handle(read).into(), OwnedHandle::from_raw_handle(write).into()))
    }
}

fn ffmpeg(exe: &Path, args: &[OsString]) -> Command {
    use std::os::windows::process::CommandExt as _;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut command = Command::new(exe);
    command.args(args);
    command.creation_flags(CREATE_NO_WINDOW);
    command
}

type Frame = Arc<Vec<u8>>;

/// Sampled at one pixel in 64 of the brightness plane.
fn is_cut(before: &[u8], after: &[u8], width: usize, height: usize) -> bool {
    let places = (0..height).step_by(8).flat_map(|y| (0..width).step_by(8).map(move |x| y * width + x));
    cut::is_cut(places.map(|at| (before[at], after[at])))
}

enum Out {
    Ready(Frame),
    /// Being drawn, into this staging slot.
    Drawing(usize),
}

fn run() -> Result<()> {
    let args = parse_args()?;
    let (width, height) = args.size;
    let matrix = args.matrix.as_deref().unwrap_or(if height >= 720 { "bt709" } else { "smpte170m" });
    let weights = convert::weights(matrix).ok_or("bad --matrix")?;
    let gpu = Gpu::open(args.adapter)?;
    let mut generator = Generator::new(&gpu, &args.dll, width, height, args.quality)?;
    let converter = Converter::new(&gpu, width, height, weights)?;
    let staging = (0..IN_FLIGHT).map(|_| converter.staging(&gpu)).collect::<Result<Vec<_>>>()?;
    let size = Converter::frame_bytes(width, height);

    let failed = |what: &str| {
        let what = what.to_owned();
        move |error: std::io::Error| format!("{what}: {error}")
    };
    let (mut input, decoded) = pipe().map_err(failed("cannot make a pipe"))?;
    let mut decoder = ffmpeg(&args.ffmpeg, &args.decode).stdin(Stdio::null()).stdout(decoded).spawn().map_err(failed("cannot start the decoder"))?;
    let dimensions = OsString::from(format!("{width}x{height}"));
    let encode: Vec<OsString> = args.encode.iter().map(|value| if value == "{size}" { dimensions.clone() } else { value.clone() }).collect();
    let (encoded, mut output) = pipe().map_err(failed("cannot make a pipe"))?;
    let mut encoder = ffmpeg(&args.ffmpeg, &encode).stdin(encoded).spawn().map_err(failed("cannot start the encoder"))?;
    eprintln!("size {width} {height}");

    let (read, frames) = mpsc::sync_channel::<Frame>(4);
    std::thread::spawn(move || {
        loop {
            let mut frame = vec![0; size];
            if input.read_exact(&mut frame).is_err() || read.send(Arc::new(frame)).is_err() {
                break;
            }
        }
    });
    let stop = Arc::new(AtomicBool::new(false));
    let (write, drawn) = mpsc::sync_channel::<Frame>(4);
    let writer = {
        let stop = Arc::clone(&stop);
        std::thread::spawn(move || {
            for frame in drawn {
                if output.write_all(&frame).is_err() {
                    // The reader went away: a seek, a closed viewer.
                    stop.store(true, Ordering::Relaxed);
                    break;
                }
            }
        })
    };

    let mut queue: VecDeque<Out> = VecDeque::new();
    let send_first = |queue: &mut VecDeque<Out>| -> Result<()> {
        let frame = match queue.pop_front() {
            None => return Ok(()),
            Some(Out::Ready(frame)) => frame,
            Some(Out::Drawing(slot)) => Arc::new(converter.read(&gpu, &staging[slot])?),
        };
        // A closed pipe is noticed by the writer, which says so.
        write.send(frame).ok();
        Ok(())
    };

    let mut newest_frame = frames.recv().map_err(|_| "the video could not be decoded")?;
    let mut previous_frame = Arc::clone(&newest_frame);
    // The network looks three frames back, so the first frame stands in for the ones before it.
    for turn in 0..3 {
        if turn < 2 {
            converter.rgb(&gpu, &newest_frame, generator.next_input());
        }
        generator.push(&gpu);
    }
    let started = Instant::now();
    let timer = args.gpu_time.then(|| gpu.timer()).transpose()?;
    let (mut in_seconds, mut out_seconds) = (0.0, 0.0);
    let mut newest = args.first_input;
    let mut cut = false;
    let (mut drawn_count, mut sources) = (0usize, 1usize);

    // As many frames out as the video lasts at the new rate.
    let total = args.frames * args.out_rate.0 * args.rate.1 / (args.out_rate.1 * args.rate.0);
    for k in args.start_output.max(0)..total {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        // Where this frame falls, counted in source frames, kept exact so that a long video doesn't drift.
        let (numerator, denominator) = (k * args.rate.0 * args.out_rate.1, args.rate.1 * args.out_rate.0);
        let mut before = numerator / denominator;
        let mut t = (numerator % denominator) as f64 / denominator as f64;
        if t > 1.0 - SNAP {
            (before, t) = (before + 1, 0.0);
        } else if t < SNAP {
            t = 0.0;
        }
        let needed = if t == 0.0 { before } else { before + 1 };
        while newest < needed {
            let Ok(frame) = frames.recv() else { break };
            previous_frame = std::mem::replace(&mut newest_frame, frame);
            let mut take = || {
                converter.rgb(&gpu, &newest_frame, generator.next_input());
                generator.push(&gpu);
            };
            match &timer {
                Some(timer) => in_seconds += gpu.time(timer, take),
                None => take(),
            }
            cut = is_cut(&previous_frame, &newest_frame, width as usize, height as usize);
            newest += 1;
            sources += 1;
        }

        while queue.len() >= IN_FLIGHT {
            send_first(&mut queue)?;
        }
        // Past the end of the video, or before the first frame decoded: the nearest frame there is.
        if newest < needed || before < args.first_input {
            queue.push_back(Out::Ready(Arc::clone(&newest_frame)));
        } else if t == 0.0 {
            queue.push_back(Out::Ready(Arc::clone(if before == newest { &newest_frame } else { &previous_frame })));
        } else if cut {
            queue.push_back(Out::Ready(Arc::clone(if t < 0.5 { &previous_frame } else { &newest_frame })));
        } else {
            let slot = drawn_count % IN_FLIGHT;
            let draw = || {
                generator.draw(&gpu, t as f32);
                converter.yuv(&gpu, &generator.output, &staging[slot]);
            };
            match &timer {
                Some(timer) => out_seconds += gpu.time(timer, draw),
                None => draw(),
            }
            gpu.flush();
            queue.push_back(Out::Drawing(slot));
            drawn_count += 1;
        }
    }
    while !queue.is_empty() && !stop.load(Ordering::Relaxed) {
        send_first(&mut queue)?;
    }
    let seconds = started.elapsed().as_secs_f64();
    if args.timing {
        eprintln!("lsfg: {} on {}: {sources} source and {drawn_count} drawn frames in {seconds:.2} s", if args.quality.performance { "performance" } else { "quality" }, gpu.adapter);
    }
    if timer.is_some() {
        let per = |total: f64, count: usize| total * 1000.0 / count.max(1) as f64;
        eprintln!("lsfg: card time {:.2} ms per source frame, {:.2} ms per drawn frame", per(in_seconds, sources - 1), per(out_seconds, drawn_count));
    }
    drop(write);
    writer.join().ok();
    let status = encoder.wait().map_err(failed("the encoder"))?;
    decoder.kill().ok();
    decoder.wait().ok();
    if status.success() || stop.load(Ordering::Relaxed) { Ok(()) } else { Err(format!("the encoder ended with {status}")) }
}

/// `--dll PATH --dump FOLDER` writes the shaders out as `<id>.dxbc`, for the translator that readies them for a phone.
fn dump(args: &[OsString]) -> Option<Result<()>> {
    let after = |flag: &str| args.iter().position(|value| value == flag).and_then(|at| args.get(at + 1)).map(PathBuf::from);
    let folder = after("--dump")?;
    Some(after("--dll").ok_or_else(|| "--dll is required".into()).and_then(|dll| {
        let mut ids: Vec<u32> = plan::shaders(false).chain(plan::shaders(true)).map(|(id, _)| id).collect();
        ids.sort_unstable();
        ids.dedup();
        for (id, code) in ids.iter().zip(dll::shaders(&dll, &ids)?) {
            std::fs::write(folder.join(format!("{id}.dxbc")), code).map_err(|error| format!("cannot write a shader: {error}"))?;
        }
        Ok(())
    }))
}

fn main() {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    let result = dump(&args).unwrap_or_else(run);
    if let Err(error) = &result {
        eprintln!("lsfg: {error}");
    }
    std::process::exit(i32::from(result.is_err()));
}

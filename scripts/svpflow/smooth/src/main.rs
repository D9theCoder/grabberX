//! `grabberx-smooth`: runs one ffmpeg to decode a video, draws the frames in between, and hands them to a second
//! ffmpeg whose output is this program's own. Raw frames run to gigabytes a second, far too much to pass through the
//! app's server, so they only cross pipes between these three processes.
//!
//! `grabberx-smooth <flags> -- <ffmpeg> <decode arguments> --encode <encode arguments>`, where `{size}` in the encode
//! arguments becomes the size of the frames drawn.

#[path = "../../../native/pipes.rs"]
mod pipes;

use std::collections::{BTreeMap, VecDeque};
use std::ffi::OsString;
use std::io::{PipeReader, Read as _, Write as _};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, mpsc};

use grabberx_smooth::{Engine, Options, Source, VideoInfo, frame_bytes};

/// Source frames held behind the newest one. open-svpflow asks in order, but reads a few back.
const HELD: usize = 48;
const WORKERS: i64 = 6;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

struct Pipe {
    state: Mutex<Ring>,
}

struct Ring {
    input: PipeReader,
    next: i64,
    frames: VecDeque<(i64, Vec<u8>)>,
    size: usize,
    ended: bool,
}

impl Source for Pipe {
    fn frame(&self, n: i64, with: &mut dyn FnMut(&[u8])) -> bool {
        let mut ring = lock(&self.state);
        // A run from part way in is also asked for frames before its first, so there must be one to hand back.
        while !ring.ended && (ring.next <= n || ring.frames.is_empty()) {
            let mut buffer = if ring.frames.len() >= HELD { ring.frames.pop_front().map_or_else(Vec::new, |(_, buffer)| buffer) } else { Vec::new() };
            buffer.resize(ring.size, 0);
            if ring.input.read_exact(&mut buffer).is_err() {
                ring.ended = true;
                break;
            }
            let index = ring.next;
            ring.frames.push_back((index, buffer));
            ring.next += 1;
        }
        // Before the start or past the end: the nearest frame there is.
        let found = ring.frames.iter().min_by_key(|(index, _)| (index - n).abs());
        match found {
            Some((_, frame)) => {
                with(frame);
                true
            }
            None => false,
        }
    }
}

struct Args {
    libs: PathBuf,
    width: i32,
    height: i32,
    rate: (i64, i64),
    frames: i32,
    first_input: i64,
    start_output: i64,
    options: Options,
    ffmpeg: PathBuf,
    decode: Vec<OsString>,
    encode: Vec<OsString>,
}

fn parse_args() -> Result<Args, String> {
    let mut values = std::env::args_os().skip(1);
    let mut libs = None;
    let (mut size, mut rate, mut frames, mut first_input, mut start_output) = (None, None, None, 0, 0);
    let mut options = Options { super_opt: "{}".into(), analyse_opt: "{}".into(), smooth_opt: "{}".into(), half_search: false, nvof: false };
    let mut ffmpeg = None;
    let pair = |text: &str, separator: char| -> Option<(i64, i64)> {
        let (a, b) = text.split_once(separator)?;
        Some((a.parse().ok()?, b.parse().ok()?))
    };
    while let Some(flag) = values.next() {
        let flag = flag.into_string().map_err(|_| "an argument isn't text")?;
        match flag.as_str() {
            "--half" => options.half_search = true,
            "--nvof" => options.nvof = true,
            "--" => {
                ffmpeg = values.next().map(PathBuf::from);
                break;
            }
            _ => {
                let value = values.next().and_then(|value| value.into_string().ok()).ok_or_else(|| format!("{flag} needs a value"))?;
                match flag.as_str() {
                    "--libs" => libs = Some(PathBuf::from(value)),
                    "--size" => size = pair(&value, 'x'),
                    "--fps" => rate = pair(&value, '/'),
                    "--frames" => frames = value.parse().ok(),
                    "--first-input" => first_input = value.parse().map_err(|_| "bad --first-input")?,
                    "--start-output" => start_output = value.parse().map_err(|_| "bad --start-output")?,
                    "--super" => options.super_opt = value,
                    "--analyse" => options.analyse_opt = value,
                    "--smooth" => options.smooth_opt = value,
                    _ => return Err(format!("unknown argument {flag}")),
                }
            }
        }
    }
    let (decode, encode) = pipes::split_encode(values.collect())?;
    let (width, height) = size.ok_or("--size WxH is required")?;
    Ok(Args {
        libs: libs.ok_or("--libs is required")?,
        width: width as i32,
        height: height as i32,
        rate: rate.ok_or("--fps N/D is required")?,
        frames: frames.ok_or("--frames is required")?,
        first_input,
        start_output,
        options,
        ffmpeg: ffmpeg.ok_or("-- FFMPEG is required")?,
        decode,
        encode,
    })
}

fn open(args: &Args, input: &PipeReader, options: &Options) -> Result<Engine, String> {
    let info = VideoInfo { format: 0, width: args.width, height: args.height, fps_num: args.rate.0, fps_den: args.rate.1, num_frames: args.frames };
    let pipe = Pipe {
        state: Mutex::new(Ring {
            input: input.try_clone().map_err(|error| error.to_string())?,
            // A run that starts part way into the video numbers its frames from there.
            next: args.first_input,
            frames: VecDeque::new(),
            size: frame_bytes(args.width as usize, args.height as usize),
            ended: false,
        }),
    };
    Engine::open(Some(&args.libs), info, Box::new(pipe), options)
}

fn run() -> Result<(), String> {
    let args = parse_args()?;
    let (input, decoded) = pipes::pipe()?;
    let decoder = pipes::ffmpeg(&args.ffmpeg, &args.decode).stdin(Stdio::null()).stdout(decoded).spawn().map_err(|error| format!("cannot start the decoder: {error}"))?;
    let engine = match open(&args, &input, &args.options) {
        Ok(engine) => engine,
        Err(error) => {
            // A card without OpenCL can still draw on the processor.
            eprintln!("smooth: {error}; drawing on the processor");
            let mut options = args.options.clone();
            options.super_opt = "{\"gpu\":0}".into();
            options.nvof = false;
            open(&args, &input, &options)?
        }
    };
    // Only the engine reads from here on, so the decoder sees the pipe break when the engine goes.
    drop(input);
    let out = engine.info();
    let total = i64::from(out.num_frames);
    let size = frame_bytes(out.width as usize, out.height as usize);

    // Ambient light makes a wider picture, so the encoder is told the size the frames really have.
    let encode = pipes::sized(&args.encode, out.width, out.height);
    let (encoded, mut output) = pipes::pipe()?;
    let encoder = pipes::ffmpeg(&args.ffmpeg, &encode).stdin(encoded).spawn().map_err(|error| format!("cannot start the encoder: {error}"))?;
    eprintln!("size {} {}", out.width, out.height);

    let engine = Arc::new(engine);
    let next = Arc::new(AtomicI64::new(args.start_output.clamp(0, total)));
    let stop = Arc::new(AtomicBool::new(false));
    // Frame buffers go round: making a new one of several megabytes for every frame costs more than drawing into it.
    let spare: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
    let (send, receive) = mpsc::sync_channel::<(i64, Result<Vec<u8>, String>)>(WORKERS as usize);
    for _ in 0..WORKERS {
        let (engine, next, stop, spare, send) = (Arc::clone(&engine), Arc::clone(&next), Arc::clone(&stop), Arc::clone(&spare), send.clone());
        std::thread::spawn(move || {
            while !stop.load(Ordering::Relaxed) {
                let n = next.fetch_add(1, Ordering::Relaxed);
                if n >= total {
                    break;
                }
                let mut frame = lock(&spare).pop().unwrap_or_else(|| vec![0; size]);
                let made = engine.frame(n as i32, &mut frame).map(|()| frame);
                if send.send((n, made)).is_err() {
                    break;
                }
            }
        });
    }
    drop(send);
    let mut waiting = BTreeMap::new();
    let mut expected = args.start_output.clamp(0, total);
    'frames: for (n, made) in receive {
        waiting.insert(n, made?);
        while let Some(frame) = waiting.remove(&expected) {
            if output.write_all(&frame).is_err() {
                // The reader went away: a seek, a closed viewer.
                stop.store(true, Ordering::Relaxed);
                break 'frames;
            }
            lock(&spare).push(frame);
            expected += 1;
        }
    }
    drop(output);
    pipes::finish(encoder, decoder, stop.load(Ordering::Relaxed))
}

fn main() {
    let result = run();
    if let Err(error) = &result {
        eprintln!("smooth: {error}");
    }
    // The workers may still be inside the library; leaving the process is the safe way to stop them.
    std::process::exit(i32::from(result.is_err()));
}

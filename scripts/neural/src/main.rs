//! `grabberx-neural`: runs one ffmpeg to decode a video, draws the frames in between with the neural network RIFE, and
//! hands them to a second ffmpeg whose output is this program's own. It takes the same pipes as `grabberx-smooth` and
//! `grabberx-lsfg`, so raw frames never pass through the app's server.
//!
//! `grabberx-neural <flags> -- <ffmpeg> <decode arguments> --encode <encode arguments>`, where `{size}` in the encode
//! arguments becomes the size of the frames drawn.

#[path = "../../lsfg/src/cut.rs"]
mod cut;
mod engine;
mod model;
mod pace;
#[path = "../../native/pipes.rs"]
mod pipes;
mod timeline;

use std::ffi::OsString;
use std::io::{Read as _, Write as _};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::Instant;

use engine::Engine;
use pace::{Cost, Need, Watch};

type Result<T> = std::result::Result<T, String>;

struct Args {
    size: (u32, u32),
    rate: (i64, i64),
    out_rate: (i64, i64),
    frames: i64,
    first_input: i64,
    start_output: i64,
    /// The most pixels of the shorter side that motion is looked for in.
    detail: u32,
    /// The speed it is watched at while it is made, to keep up with. None when nobody waits for it.
    live: Option<f64>,
    matrix: Option<String>,
    cache: Option<PathBuf>,
    /// The card, by Vulkan's number, or -1 for the fastest.
    gpu: i32,
    timing: bool,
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
    let (mut size, mut rate, mut out_rate, mut frames, mut ffmpeg) = (None, None, None, None, None);
    let (mut first_input, mut start_output, mut detail, mut live, mut matrix, mut cache, mut gpu, mut timing) = (0, 0, u32::MAX, None, None, None, -1, false);
    while let Some(flag) = values.next() {
        let flag = flag.into_string().map_err(|_| "an argument isn't text")?;
        match flag.as_str() {
            "--timing" => timing = true,
            "--" => {
                ffmpeg = values.next().map(PathBuf::from);
                break;
            }
            _ => {
                let value = values.next().ok_or_else(|| format!("{flag} needs a value"))?;
                if flag == "--cache" {
                    cache = Some(PathBuf::from(value));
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
                    "--detail" => detail = value.parse().ok().filter(|side| (64..=4320).contains(side)).ok_or_else(bad)?,
                    "--live" => live = Some(value.parse().ok().filter(|speed| (0.01..=16.0).contains(speed)).ok_or_else(bad)?),
                    "--matrix" => matrix = Some(value),
                    "--gpu" => gpu = value.parse().map_err(|_| bad())?,
                    _ => return Err(format!("unknown argument {flag}")),
                }
            }
        }
    }
    let (decode, encode) = pipes::split_encode(values.collect())?;
    let (width, height) = size.ok_or("--size WxH is required")?;
    if !(64..=7680).contains(&width) || !(64..=7680).contains(&height) {
        return Err("the frame size is out of range".into());
    }
    Ok(Args {
        size: (width as u32, height as u32),
        rate: rate.ok_or("--fps N/D is required")?,
        out_rate: out_rate.ok_or("--out-fps N/D is required")?,
        frames: frames.ok_or("--frames is required")?,
        first_input,
        start_output,
        detail,
        live,
        matrix,
        cache,
        gpu,
        timing,
        ffmpeg: ffmpeg.ok_or("-- FFMPEG is required")?,
        decode,
        encode,
    })
}

type Frame = Arc<Vec<u8>>;

/// Sampled at one pixel in 64 of the brightness plane.
fn is_cut(before: &[u8], after: &[u8], width: usize, height: usize) -> bool {
    let places = (0..height).step_by(8).flat_map(|y| (0..width).step_by(8).map(move |x| y * width + x));
    cut::is_cut(places.map(|at| (before[at], after[at])))
}

/// Seconds a call takes.
fn timed<T>(call: impl FnOnce() -> Result<T>) -> Result<(T, f64)> {
    let started = Instant::now();
    let made = call()?;
    Ok((made, started.elapsed().as_secs_f64()))
}

/// Leaves the engine at the largest of `sides` that keeps up with `need`, or the smallest, and returns those still under it.
/// Every size runs the same programs, so each is only tried.
fn settle(engine: &mut Engine, frame: &[u8], sides: &[u32], need: Need) -> Result<Vec<u32>> {
    // The card needs a moment of work before it runs at its full speed.
    engine.resize(sides[sides.len() - 1])?;
    let warming = Instant::now();
    while warming.elapsed().as_millis() < 80 {
        engine.draw(0.5)?;
    }
    for (at, &side) in sides.iter().enumerate() {
        engine.resize(side)?;
        // The first at a new size also makes room on the card.
        engine.push(frame)?;
        engine.draw(0.5)?;
        let ((), source) = timed(|| engine.push(frame))?;
        let (_, first) = timed(|| engine.draw(0.4))?;
        let cost = Cost { source, drawn: first.min(timed(|| engine.draw(0.6))?.1) };
        if need.is_met(cost) {
            return Ok(sides[at + 1..].to_vec());
        }
    }
    Ok(Vec::new())
}

fn run() -> Result<()> {
    let args = parse_args()?;
    let (width, height) = args.size;
    let matrix = args.matrix.as_deref().unwrap_or(if height >= 720 { "bt709" } else { "smpte170m" });
    let colour = engine::colour(matrix).ok_or("bad --matrix")?;
    let size = engine::frame_bytes(width, height);

    // Reading starts first, so the first frames are there once the engine is.
    let (mut input, decoded) = pipes::pipe()?;
    let decoder = pipes::ffmpeg(&args.ffmpeg, &args.decode).stdin(Stdio::null()).stdout(decoded).spawn().map_err(|error| format!("cannot start the decoder: {error}"))?;
    let (read, frames) = mpsc::sync_channel::<Frame>(4);
    std::thread::spawn(move || {
        loop {
            let mut frame = vec![0; size];
            if input.read_exact(&mut frame).is_err() || read.send(Arc::new(frame)).is_err() {
                break;
            }
        }
    });

    let sides = pace::candidates(width.min(height), args.detail);
    let mut engine = Engine::open(args.gpu, args.cache.as_deref(), args.size, sides[0], colour)?;
    let mut newest_frame = frames.recv().map_err(|_| "the video could not be decoded")?;
    engine.push(&newest_frame)?;
    engine.push(&newest_frame)?;
    let mut smaller = match args.live {
        Some(speed) => settle(&mut engine, &newest_frame, &sides, Need::new(args.rate, args.out_rate, speed))?.into_iter(),
        None => Vec::new().into_iter(),
    };

    let encode = pipes::sized(&args.encode, width, height);
    let (encoded, mut output) = pipes::pipe()?;
    let encoder = pipes::ffmpeg(&args.ffmpeg, &encode).stdin(encoded).spawn().map_err(|error| format!("cannot start the encoder: {error}"))?;
    eprintln!("size {width} {height}");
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

    let mut previous_frame = Arc::clone(&newest_frame);
    let started = Instant::now();
    let (mut newest, mut cut, mut watch) = (args.first_input, false, Watch::default());
    let (mut in_seconds, mut out_seconds) = (0.0, 0.0);
    let (mut drawn_count, mut sources) = (0usize, 1usize);
    let frame_plays = args.live.map(|speed| args.out_rate.1 as f64 / args.out_rate.0 as f64 / speed);

    for k in args.start_output.max(0)..timeline::total(args.frames, args.rate, args.out_rate) {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        let (before, t) = timeline::place(k, args.rate, args.out_rate);
        let needed = if t == 0.0 { before } else { before + 1 };
        let mut worked = 0.0;
        while newest < needed {
            let Ok(frame) = frames.recv() else { break };
            previous_frame = std::mem::replace(&mut newest_frame, frame);
            worked += timed(|| engine.push(&newest_frame))?.1;
            cut = is_cut(&previous_frame, &newest_frame, width as usize, height as usize);
            newest += 1;
            sources += 1;
        }
        in_seconds += worked;
        // Past the end of the video, or before the first frame decoded: the nearest frame there is.
        let frame = if newest < needed || before < args.first_input {
            Arc::clone(&newest_frame)
        } else if t == 0.0 {
            Arc::clone(if before == newest { &newest_frame } else { &previous_frame })
        } else if cut {
            Arc::clone(if t < 0.5 { &previous_frame } else { &newest_frame })
        } else {
            let (made, took) = timed(|| engine.draw(t as f32))?;
            out_seconds += took;
            worked += took;
            drawn_count += 1;
            Arc::new(made)
        };
        // A closed pipe is noticed by the writer, which says so.
        write.send(frame).ok();
        if let Some(plays) = frame_plays
            && watch.add(worked, plays)
            && let Some(side) = smaller.next()
        {
            engine.resize(side)?;
        }
    }
    if args.timing {
        let (small_width, small_height, card) = engine.about();
        let per = |total: f64, count: usize| total * 1000.0 / count.max(1) as f64;
        eprintln!("rife: motion at {small_width}x{small_height} on {card}: {sources} source and {drawn_count} drawn frames in {:.2} s", started.elapsed().as_secs_f64());
        eprintln!("rife: {:.2} ms per source frame, {:.2} ms per drawn frame", per(in_seconds, sources - 1), per(out_seconds, drawn_count));
    }
    drop(write);
    writer.join().ok();
    pipes::finish(encoder, decoder, stop.load(Ordering::Relaxed))
}

fn main() {
    let result = run();
    if let Err(error) = &result {
        eprintln!("rife: {error}");
    }
    std::process::exit(i32::from(result.is_err()));
}

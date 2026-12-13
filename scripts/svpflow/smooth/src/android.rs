//! The phone's side: the player hands in RGBA frames and asks for smoothed ones.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use jni::JNIEnv;
use jni::objects::{JByteBuffer, JClass, JString};
use jni::sys::{jboolean, jint, jlong, jlongArray};

use crate::{Engine, Options, Source, VideoInfo, frame_bytes};

const HELD: usize = 24;
/** Source frames after a pair's first that a smoothed frame may look at; `LOOKAHEAD` in `SmoothShaderProgram.kt`. */
const LOOKAHEAD: i64 = 2;

type Frames = Arc<Mutex<VecDeque<(i64, Vec<u8>)>>>;

struct Held(Frames);

impl Source for Held {
    fn frame(&self, n: i64, with: &mut dyn FnMut(&[u8])) -> bool {
        let frames = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        match frames.iter().min_by_key(|(index, _)| (index - n).abs()) {
            Some((_, frame)) => {
                with(frame);
                true
            }
            None => false,
        }
    }
}

struct Session {
    engine: Engine,
    frames: Frames,
    width: usize,
    height: usize,
    /** How many source frames one smoothed frame advances. */
    step: f64,
}

fn string(env: &mut JNIEnv, value: &JString) -> Option<String> {
    env.get_string(value).ok().map(Into::into)
}

fn throw(env: &mut JNIEnv, message: &str) {
    let _ = env.throw_new("java/lang/IllegalStateException", message);
}

/// # Safety
/// `buffer` must be a direct ByteBuffer that stays alive for the call.
unsafe fn bytes<'a>(env: &mut JNIEnv, buffer: &JByteBuffer, needed: usize) -> Option<&'a mut [u8]> {
    let address = env.get_direct_buffer_address(buffer).ok()?;
    let capacity = env.get_direct_buffer_capacity(buffer).ok()?;
    (capacity >= needed).then(|| unsafe { std::slice::from_raw_parts_mut(address, needed) })
}

/// Full-range BT.601, the inverse of the shader that draws the result.
fn rgba_to_yuv(rgba: &[u8], yuv: &mut [u8], width: usize, height: usize) {
    let (luma, chroma) = yuv.split_at_mut(width * height);
    let (blue, red) = chroma.split_at_mut((width / 2) * (height / 2));
    for (y, pixel) in luma.iter_mut().zip(rgba.chunks_exact(4)) {
        let (r, g, b) = (u32::from(pixel[0]), u32::from(pixel[1]), u32::from(pixel[2]));
        *y = ((77 * r + 150 * g + 29 * b + 128) >> 8) as u8;
    }
    for row in 0..height / 2 {
        for column in 0..width / 2 {
            let mut sum = [0i32; 3];
            for (dx, dy) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                let at = ((row * 2 + dy) * width + column * 2 + dx) * 4;
                for (total, value) in sum.iter_mut().zip(&rgba[at..at + 3]) {
                    *total += i32::from(*value);
                }
            }
            let [r, g, b] = sum;
            let index = row * (width / 2) + column;
            blue[index] = (((-43 * r - 85 * g + 128 * b + 512) >> 10) + 128).clamp(0, 255) as u8;
            red[index] = (((128 * r - 107 * g - 21 * b + 512) >> 10) + 128).clamp(0, 255) as u8;
        }
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_SmoothNative_open(
    mut env: JNIEnv,
    _class: JClass,
    width: jint,
    height: jint,
    fps_num: jlong,
    fps_den: jlong,
    super_opt: JString,
    analyse_opt: JString,
    smooth_opt: JString,
    half_search: jboolean,
    nvof: jboolean,
) -> jlong {
    let (Some(super_opt), Some(analyse_opt), Some(smooth_opt)) =
        (string(&mut env, &super_opt), string(&mut env, &analyse_opt), string(&mut env, &smooth_opt))
    else {
        throw(&mut env, "the parameters could not be read");
        return 0;
    };
    let info = VideoInfo { format: 0, width, height, fps_num, fps_den, num_frames: 1 << 24 };
    let options = Options { super_opt, analyse_opt, smooth_opt, half_search: half_search != 0, nvof: nvof != 0 };
    let frames: Frames = Arc::default();
    let engine = Engine::open(None, info, Box::new(Held(Arc::clone(&frames))), &options).or_else(|first| {
        // A phone without OpenCL can still draw on the processor.
        let fallback = Options { super_opt: "{\"gpu\":0}".into(), nvof: false, ..options.clone() };
        Engine::open(None, info, Box::new(Held(Arc::clone(&frames))), &fallback).map_err(|_| first)
    });
    match engine {
        Ok(engine) => {
            let out = engine.info();
            let step = (fps_num as f64 / fps_den as f64) / (out.fps_num as f64 / out.fps_den as f64);
            Box::into_raw(Box::new(Session { engine, frames, width: width as usize, height: height as usize, step })) as jlong
        }
        Err(error) => {
            throw(&mut env, &error);
            0
        }
    }
}

/// Keeps source frame `index`, read from the screen's RGBA.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_SmoothNative_push(mut env: JNIEnv, _class: JClass, handle: jlong, index: jlong, rgba: JByteBuffer) {
    // SAFETY: `handle` came from `open` and Kotlin closes it only after the last call.
    let session = unsafe { &*(handle as *const Session) };
    let (width, height) = (session.width, session.height);
    // SAFETY: the buffer is Kotlin's direct read-back buffer, alive for the call.
    let Some(rgba) = (unsafe { bytes(&mut env, &rgba, width * height * 4) }) else {
        throw(&mut env, "the frame buffer is too small");
        return;
    };
    let lock = || session.frames.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    // Converted without the lock, which the library's threads need to read the frames already here.
    let oldest = {
        let mut frames = lock();
        if frames.len() >= HELD { frames.pop_front() } else { None }
    };
    let mut frame = oldest.map_or_else(Vec::new, |(_, frame)| frame);
    frame.resize(frame_bytes(width, height), 0);
    rgba_to_yuv(rgba, &mut frame, width, height);
    lock().push_back((index, frame));
    // Without this the library works ahead into frames not decoded yet, and keeps what it drew from stand-ins.
    let last = (((index - LOOKAHEAD + 1) as f64 / session.step).ceil() as i64 - 1).clamp(0, i64::from(i32::MAX));
    session.engine.set_end(last as i32);
}

/// The smoothed video's width, height, and frame rate as numerator and denominator. Ambient light widens the picture.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_SmoothNative_describe(env: JNIEnv, _class: JClass, handle: jlong) -> jlongArray {
    // SAFETY: as in `push`.
    let info = unsafe { &*(handle as *const Session) }.engine.info();
    let values = [i64::from(info.width), i64::from(info.height), info.fps_num, info.fps_den];
    let array = env.new_long_array(4).and_then(|array| env.set_long_array_region(&array, 0, &values).map(|()| array));
    array.map_or(std::ptr::null_mut(), |array| array.into_raw())
}

/// Writes smoothed frame `n` into `into` as packed 4:2:0.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_SmoothNative_render(mut env: JNIEnv, _class: JClass, handle: jlong, n: jint, into: JByteBuffer) {
    // SAFETY: as in `push`.
    let session = unsafe { &*(handle as *const Session) };
    let info = session.engine.info();
    let size = frame_bytes(info.width as usize, info.height as usize);
    // SAFETY: as in `push`.
    let Some(into) = (unsafe { bytes(&mut env, &into, size) }) else {
        throw(&mut env, "the frame buffer is too small");
        return;
    };
    if let Err(error) = session.engine.frame(n, into) {
        throw(&mut env, &error);
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_SmoothNative_close(_env: JNIEnv, _class: JClass, handle: jlong) {
    if handle != 0 {
        // SAFETY: `handle` came from `open` and is closed once.
        drop(unsafe { Box::from_raw(handle as *mut Session) });
    }
}

//! The phone's side: the player hands in 4:2:0 frames and asks for smoothed ones.

use std::collections::VecDeque;
use std::panic::{AssertUnwindSafe, catch_unwind};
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

/// Runs one call from Kotlin, turning a panic into an exception there: a panic that leaves an `extern "system"` function
/// ends the whole app.
fn guard<'l, T>(env: &mut JNIEnv<'l>, fallback: T, body: impl FnOnce(&mut JNIEnv<'l>) -> T) -> T {
    catch_unwind(AssertUnwindSafe(|| body(env))).unwrap_or_else(|_| {
        throw(env, "smooth motion failed unexpectedly");
        fallback
    })
}

/// # Safety
/// `buffer` must be a direct ByteBuffer that stays alive for the call.
unsafe fn bytes<'a>(env: &mut JNIEnv, buffer: &JByteBuffer, needed: usize) -> Option<&'a mut [u8]> {
    let address = env.get_direct_buffer_address(buffer).ok()?;
    let capacity = env.get_direct_buffer_capacity(buffer).ok()?;
    (capacity >= needed).then(|| unsafe { std::slice::from_raw_parts_mut(address, needed) })
}

/// # Safety
/// `handle` came from `open` and Kotlin closes it only after the last call.
unsafe fn session<'a>(handle: jlong) -> Option<&'a Session> {
    if handle == 0 {
        return None;
    }
    // SAFETY: the caller's promise, verified non-null above.
    Some(unsafe { &*(handle as *const Session) })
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
    guard(&mut env, 0, |env| {
        if width <= 0 || height <= 0 || fps_num <= 0 || fps_den <= 0 {
            throw(env, "invalid video dimensions or frame rate");
            return 0;
        }
        let (Some(super_opt), Some(analyse_opt), Some(smooth_opt)) =
            (string(env, &super_opt), string(env, &analyse_opt), string(env, &smooth_opt))
        else {
            throw(env, "the parameters could not be read");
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
                throw(env, &error);
                0
            }
        }
    })
}

/// Keeps source frame `index`, packed 4:2:0 as the player's shader wrote it.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_SmoothNative_push(mut env: JNIEnv, _class: JClass, handle: jlong, index: jlong, yuv: JByteBuffer) {
    guard(&mut env, (), |env| {
        // SAFETY: see `session`.
        let Some(session) = (unsafe { session(handle) }) else {
            throw(env, "smooth motion engine is closed");
            return;
        };
        // SAFETY: the buffer is Kotlin's direct read-back buffer, alive for the call.
        let Some(yuv) = (unsafe { bytes(env, &yuv, frame_bytes(session.width, session.height)) }) else {
            throw(env, "the frame buffer is too small");
            return;
        };
        let lock = || session.frames.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        // Copied without the lock, which the library's threads need to read the frames already here.
        let oldest = {
            let mut frames = lock();
            if frames.len() >= HELD { frames.pop_front() } else { None }
        };
        let mut frame = oldest.map_or_else(Vec::new, |(_, frame)| frame);
        frame.clear();
        frame.extend_from_slice(yuv);
        lock().push_back((index, frame));
        // Without this the library works ahead into frames not decoded yet, and keeps what it drew from stand-ins.
        let last = (((index - LOOKAHEAD + 1) as f64 / session.step).ceil() as i64 - 1).clamp(0, i64::from(i32::MAX));
        session.engine.set_end(last as i32);
    })
}

/// The smoothed video's width, height, and frame rate as numerator and denominator. Ambient light widens the picture.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_SmoothNative_describe(mut env: JNIEnv, _class: JClass, handle: jlong) -> jlongArray {
    guard(&mut env, std::ptr::null_mut(), |env| {
        // SAFETY: see `session`.
        let Some(session) = (unsafe { session(handle) }) else {
            throw(env, "smooth motion engine is closed");
            return std::ptr::null_mut();
        };
        let info = session.engine.info();
        let values = [i64::from(info.width), i64::from(info.height), info.fps_num, info.fps_den];
        let array = env.new_long_array(4).and_then(|array| env.set_long_array_region(&array, 0, &values).map(|()| array));
        array.map_or(std::ptr::null_mut(), |array| array.into_raw())
    })
}

/// Writes smoothed frame `n` into `into` as packed 4:2:0.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_SmoothNative_render(mut env: JNIEnv, _class: JClass, handle: jlong, n: jint, into: JByteBuffer) {
    guard(&mut env, (), |env| {
        // SAFETY: see `session`.
        let Some(session) = (unsafe { session(handle) }) else {
            throw(env, "smooth motion engine is closed");
            return;
        };
        let info = session.engine.info();
        let size = frame_bytes(info.width as usize, info.height as usize);
        // SAFETY: as in `push`.
        let Some(into) = (unsafe { bytes(env, &into, size) }) else {
            throw(env, "the frame buffer is too small");
            return;
        };
        if let Err(error) = session.engine.frame(n, into) {
            throw(env, &error);
        }
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_SmoothNative_close(mut env: JNIEnv, _class: JClass, handle: jlong) {
    guard(&mut env, (), |_| {
        if handle != 0 {
            // SAFETY: `handle` came from `open` and is closed once.
            drop(unsafe { Box::from_raw(handle as *mut Session) });
        }
    })
}

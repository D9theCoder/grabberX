//! The phone's side of LSFG, called by `LsfgNative.kt`: change both together. `create`, `close` and the two
//! about shader files may run on any thread; every other call runs on the player's OpenGL thread.

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;

use jni::JNIEnv;
use jni::objects::{JBooleanArray, JClass, JFloatArray, JString};
use jni::sys::{jboolean, jfloat, jint, jintArray, jlong, jstring};

use crate::import;
use crate::phone::{self, Engine};
use crate::plan::{Quality, Version};
use crate::translator::translate;

fn throw(env: &mut JNIEnv, message: &str) {
    let _ = env.throw_new("java/lang/IllegalStateException", message);
}

/// Runs one call from Kotlin, turning a panic into an exception there: a panic that leaves an `extern "system"` function
/// ends the whole app.
fn guard<'l, T>(env: &mut JNIEnv<'l>, fallback: T, body: impl FnOnce(&mut JNIEnv<'l>) -> T) -> T {
    catch_unwind(AssertUnwindSafe(|| body(env))).unwrap_or_else(|_| {
        throw(env, "LSFG failed unexpectedly");
        fallback
    })
}

/// # Safety
/// `handle` is one `create` returned that `close` hasn't had, and no other call is using it.
unsafe fn engine<'a>(handle: jlong) -> Option<&'a mut Engine> {
    if handle == 0 {
        return None;
    }
    // SAFETY: the caller's promise, verified non-null above.
    Some(unsafe { &mut *(handle as *mut Engine) })
}

fn text(env: &mut JNIEnv, value: &JString) -> Option<String> {
    env.get_string(value).ok().map(String::from)
}

/// `flow_scales` and `performances` are the tiers, the heaviest first.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_create(
    mut env: JNIEnv,
    _class: JClass,
    width: jint,
    height: jint,
    version: JString,
    flow_scales: JFloatArray,
    performances: JBooleanArray,
    outputs: jint,
    shaders: JString,
    cache: JString,
) -> jlong {
    guard(&mut env, 0, |env| {
        let (Some(shaders), Some(cache)) = (text(env, &shaders), text(env, &cache)) else {
            throw(env, "bad paths");
            return 0;
        };
        let Some(version) = text(env, &version).and_then(|version| Version::parse(&version)) else {
            throw(env, "bad LSFG version");
            return 0;
        };
        let count = env.get_array_length(&flow_scales).unwrap_or(0).clamp(0, 8) as usize;
        let (mut scales, mut lighter) = (vec![0.0; count], vec![0; count]);
        let read = env.get_float_array_region(&flow_scales, 0, &mut scales).and_then(|()| env.get_boolean_array_region(&performances, 0, &mut lighter));
        if read.is_err() || count == 0 {
            throw(env, "bad LSFG tiers");
            return 0;
        }
        let tiers = scales.iter().zip(&lighter).map(|(&flow_scale, &performance)| Quality {
            version,
            flow_scale: flow_scale.clamp(0.25, 1.0),
            performance: performance != 0,
            hdr: false,
            first_iteration: false,
        });
        let tiers: Vec<Quality> = tiers.collect();
        match Engine::new(width.max(64) as u32, height.max(64) as u32, &tiers, outputs.clamp(1, 64) as usize, Path::new(&shaders), Path::new(&cache)) {
            Ok(engine) => Box::into_raw(Box::new(engine)) as jlong,
            Err(error) => {
                throw(env, &error);
                0
            }
        }
    })
}

/// The tier the next source frame goes to, by its place in what `create` was given.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_select(mut env: JNIEnv, _class: JClass, handle: jlong, tier: jint) {
    guard(&mut env, (), |env| {
        // SAFETY: see `engine`.
        let Some(engine) = (unsafe { engine(handle) }) else {
            throw(env, "LSFG engine is closed");
            return;
        };
        if !usize::try_from(tier).is_ok_and(|tier| engine.select(tier)) {
            throw(env, "no such LSFG tier");
        }
    })
}

/// The textures of the shared pictures: the inputs first, then the outputs.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_attach(mut env: JNIEnv, _class: JClass, handle: jlong) -> jintArray {
    guard(&mut env, std::ptr::null_mut(), |env| {
        // SAFETY: see `engine`.
        let Some(engine) = (unsafe { engine(handle) }) else {
            throw(env, "LSFG engine is closed");
            return std::ptr::null_mut();
        };
        let textures = match engine.attach() {
            Ok(textures) => textures.into_iter().map(|texture| texture as jint).collect::<Vec<_>>(),
            Err(error) => {
                throw(env, &error);
                return std::ptr::null_mut();
            }
        };
        let Ok(array) = env.new_int_array(textures.len() as i32) else { return std::ptr::null_mut() };
        if env.set_int_array_region(&array, 0, &textures).is_err() {
            return std::ptr::null_mut();
        }
        array.into_raw()
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_claim(mut env: JNIEnv, _class: JClass, handle: jlong, slot: jint) {
    guard(&mut env, (), |env| {
        // SAFETY: see `engine`.
        let Some(engine) = (unsafe { engine(handle) }) else {
            throw(env, "LSFG engine is closed");
            return;
        };
        if let Err(error) = engine.claim(slot.max(0) as usize) {
            throw(env, &error);
        }
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_push(mut env: JNIEnv, _class: JClass, handle: jlong, slot: jint, prime: jboolean) -> jlong {
    guard(&mut env, -1, |env| {
        // SAFETY: see `engine`.
        let Some(engine) = (unsafe { engine(handle) }) else {
            throw(env, "LSFG engine is closed");
            return -1;
        };
        match engine.push((slot.max(0) as usize) % phone::INPUTS, prime != 0) {
            Ok(number) => number as jlong,
            Err(error) => {
                throw(env, &error);
                -1
            }
        }
    })
}

/// The output the frame is being drawn into, or -1 when none is free.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_draw(mut env: JNIEnv, _class: JClass, handle: jlong, t: jfloat) -> jint {
    guard(&mut env, -1, |env| {
        // SAFETY: see `engine`.
        let Some(engine) = (unsafe { engine(handle) }) else {
            throw(env, "LSFG engine is closed");
            return -1;
        };
        match engine.draw(t.clamp(0.0, 1.0)) {
            Ok(slot) => slot.map_or(-1, |slot| slot as jint),
            Err(error) => {
                throw(env, &error);
                -1
            }
        }
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_ready(mut env: JNIEnv, _class: JClass, handle: jlong, slot: jint) -> jboolean {
    guard(&mut env, 0, |env| {
        // SAFETY: see `engine`.
        let Some(engine) = (unsafe { engine(handle) }) else {
            throw(env, "LSFG engine is closed");
            return 0;
        };
        jboolean::from(engine.ready(slot.max(0) as usize))
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_give(mut env: JNIEnv, _class: JClass, handle: jlong, slot: jint) {
    guard(&mut env, (), |env| {
        // SAFETY: see `engine`.
        let Some(engine) = (unsafe { engine(handle) }) else {
            throw(env, "LSFG engine is closed");
            return;
        };
        engine.give(slot.max(0) as usize);
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_cut(mut env: JNIEnv, _class: JClass, handle: jlong, number: jlong) -> jboolean {
    guard(&mut env, 0, |env| {
        // SAFETY: see `engine`.
        let Some(engine) = (unsafe { engine(handle) }) else {
            throw(env, "LSFG engine is closed");
            return 0;
        };
        jboolean::from(engine.cut(number.max(0) as u64))
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_detach(mut env: JNIEnv, _class: JClass, handle: jlong) {
    guard(&mut env, (), |env| {
        // SAFETY: see `engine`.
        let Some(engine) = (unsafe { engine(handle) }) else {
            throw(env, "LSFG engine is closed");
            return;
        };
        engine.detach();
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_close(mut env: JNIEnv, _class: JClass, handle: jlong) {
    guard(&mut env, (), |_| {
        if handle != 0 {
            // SAFETY: `create` made it, and the caller uses it no more.
            drop(unsafe { Box::from_raw(handle as *mut Engine) });
        }
    })
}

/// Nanoseconds the card takes over a source frame of `tier` and the `made` frames drawn after it, or 0 when it hasn't been
/// measured since the last call.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_cost(mut env: JNIEnv, _class: JClass, handle: jlong, tier: jint, made: jfloat) -> jlong {
    guard(&mut env, 0, |_| {
        // SAFETY: see `engine`.
        let Some(engine) = (unsafe { engine(handle) }) else { return 0 };
        usize::try_from(tier).ok().and_then(|tier| engine.cost(tier, made)).map_or(0, |time| time as jlong)
    })
}

/// Translates the Lossless.dll at `source` into `folder`. Returns the names of the files made, one per line. Runs anywhere.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_importShaders(mut env: JNIEnv, _class: JClass, source: JString, folder: JString) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let (Some(source), Some(folder)) = (text(env, &source), text(env, &folder)) else {
            throw(env, "bad paths");
            return std::ptr::null_mut();
        };
        match import::import(Path::new(&source), Path::new(&folder), &translate) {
            Ok(names) => env.new_string(names.join("\n")).map_or(std::ptr::null_mut(), JString::into_raw),
            Err(error) => {
                throw(env, &error);
                std::ptr::null_mut()
            }
        }
    })
}

/// Whether the shaders at `path` are whole. Runs anywhere.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_isWhole(mut env: JNIEnv, _class: JClass, path: JString) -> jboolean {
    guard(&mut env, 0, |env| jboolean::from(text(env, &path).is_some_and(|path| import::is_whole(Path::new(&path)))))
}

//! The phone's side of RIFE, called by `RifeNative.kt`: change both together. `create` and `close` may run on any thread;
//! every other call runs on the player's OpenGL thread.

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;

use jni::JNIEnv;
use jni::objects::{JClass, JIntArray, JString};
use jni::sys::{jboolean, jfloat, jint, jintArray, jlong};

use crate::phone::Engine;

fn throw(env: &mut JNIEnv, message: &str) {
    let _ = env.throw_new("java/lang/IllegalStateException", message);
}

/// Runs one call from Kotlin, turning a failure or a panic into an exception there: a panic that leaves an
/// `extern "system"` function ends the whole app.
fn guard<'l, T>(env: &mut JNIEnv<'l>, fallback: T, body: impl FnOnce(&mut JNIEnv<'l>) -> Result<T, String>) -> T {
    match catch_unwind(AssertUnwindSafe(|| body(env))) {
        Ok(Ok(value)) => value,
        Ok(Err(error)) => {
            throw(env, &error);
            fallback
        }
        Err(_) => {
            throw(env, "RIFE failed unexpectedly");
            fallback
        }
    }
}

/// # Safety
/// `handle` is one `create` returned that `close` hasn't had, and no other call is using it.
unsafe fn engine<'a>(handle: jlong) -> &'a mut Engine {
    // SAFETY: the caller's promise.
    unsafe { &mut *(handle as *mut Engine) }
}

/// `sides` are the tiers: the shorter side the network looks at a frame in, the largest first.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_RifeNative_create(
    mut env: JNIEnv,
    _class: JClass,
    width: jint,
    height: jint,
    sides: JIntArray,
    outputs: jint,
    cache: JString,
) -> jlong {
    guard(&mut env, 0, |env| {
        let cache = env.get_string(&cache).map(String::from).map_err(|_| "bad path")?;
        let count = env.get_array_length(&sides).unwrap_or(0).clamp(0, 8) as usize;
        let mut read = vec![0; count];
        if count == 0 || env.get_int_array_region(&sides, 0, &mut read).is_err() {
            return Err("bad RIFE tiers".into());
        }
        let tiers: Vec<u32> = read.iter().map(|&side| side.clamp(64, 4320) as u32).collect();
        let size = (width.max(64) as u32, height.max(64) as u32);
        Ok(Box::into_raw(Box::new(Engine::new(size, &tiers, outputs.clamp(1, 64) as usize, Path::new(&cache))?)) as jlong)
    })
}

/// The tier the next source frame goes to, by its place in what `create` was given.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_RifeNative_select(mut env: JNIEnv, _class: JClass, handle: jlong, tier: jint) {
    guard(&mut env, (), |_| {
        // SAFETY: see `engine`.
        let known = usize::try_from(tier).is_ok_and(|tier| unsafe { engine(handle) }.select(tier));
        if known { Ok(()) } else { Err("no such RIFE tier".into()) }
    });
}

/// The textures of the shared pictures: the inputs first, then the outputs.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_RifeNative_attach(mut env: JNIEnv, _class: JClass, handle: jlong) -> jintArray {
    guard(&mut env, std::ptr::null_mut(), |env| {
        // SAFETY: see `engine`.
        let textures: Vec<jint> = unsafe { engine(handle) }.attach()?.into_iter().map(|texture| texture as jint).collect();
        let array = env.new_int_array(textures.len() as i32).map_err(|_| "no memory")?;
        env.set_int_array_region(&array, 0, &textures).map_err(|_| "no memory")?;
        Ok(array.into_raw())
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_RifeNative_claim(mut env: JNIEnv, _class: JClass, handle: jlong, slot: jint) -> jboolean {
    // SAFETY: see `engine`.
    guard(&mut env, 0, |_| unsafe { engine(handle) }.claim(slot.max(0) as usize).map(jboolean::from))
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_RifeNative_push(mut env: JNIEnv, _class: JClass, handle: jlong, slot: jint, prime: jboolean) -> jlong {
    // SAFETY: see `engine`.
    guard(&mut env, -1, |_| unsafe { engine(handle) }.push(slot.max(0) as usize, prime != 0).map(|number| number as jlong))
}

/// The output the frame will be drawn into, or -1 when none is free.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_RifeNative_draw(mut env: JNIEnv, _class: JClass, handle: jlong, t: jfloat) -> jint {
    // SAFETY: see `engine`.
    guard(&mut env, -1, |_| Ok(unsafe { engine(handle) }.draw(t.clamp(0.0, 1.0))?.map_or(-1, |slot| slot as jint)))
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_RifeNative_ready(mut env: JNIEnv, _class: JClass, handle: jlong, slot: jint) -> jboolean {
    // SAFETY: see `engine`.
    guard(&mut env, 0, |_| Ok(jboolean::from(unsafe { engine(handle) }.ready(slot.max(0) as usize))))
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_RifeNative_give(mut env: JNIEnv, _class: JClass, handle: jlong, slot: jint) {
    guard(&mut env, (), |_| {
        // SAFETY: see `engine`.
        unsafe { engine(handle) }.give(slot.max(0) as usize);
        Ok(())
    });
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_RifeNative_cut(mut env: JNIEnv, _class: JClass, handle: jlong, number: jlong) -> jboolean {
    // SAFETY: see `engine`.
    guard(&mut env, 0, |_| Ok(jboolean::from(unsafe { engine(handle) }.cut(number.max(0) as u64))))
}

/// Nanoseconds a source frame of `tier` and the `made` frames drawn after it take, or 0 when that hasn't been measured since
/// the last call.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_RifeNative_cost(mut env: JNIEnv, _class: JClass, handle: jlong, tier: jint, made: jfloat) -> jlong {
    // SAFETY: see `engine`.
    guard(&mut env, 0, |_| Ok(usize::try_from(tier).ok().and_then(|tier| unsafe { engine(handle) }.cost(tier, made)).map_or(0, |time| time as jlong)))
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_RifeNative_detach(mut env: JNIEnv, _class: JClass, handle: jlong) {
    guard(&mut env, (), |_| {
        // SAFETY: see `engine`.
        unsafe { engine(handle) }.detach();
        Ok(())
    });
}

/// Waits for the frame being drawn, so it isn't called on the player's thread.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_RifeNative_close(mut env: JNIEnv, _class: JClass, handle: jlong) {
    guard(&mut env, (), |_| {
        if handle != 0 {
            // SAFETY: `create` made it, and the caller uses it no more.
            drop(unsafe { Box::from_raw(handle as *mut Engine) });
        }
        Ok(())
    });
}

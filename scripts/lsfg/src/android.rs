//! The phone's side of LSFG, called by `LsfgNative.kt`: change both together. `create` and `close` may run on any
//! thread; every other call runs on the player's OpenGL thread.

#![cfg(target_os = "android")]

mod cut;
mod egl;
mod phone;
mod plan;
mod vulkan;

use std::path::PathBuf;

use jni::JNIEnv;
use jni::objects::{JClass, JString};
use jni::sys::{jboolean, jfloat, jint, jintArray, jlong};

use phone::Engine;
use plan::Quality;

fn throw(env: &mut JNIEnv, message: &str) {
    let _ = env.throw_new("java/lang/IllegalStateException", message);
}

/// # Safety
/// `handle` is one `create` returned that `close` hasn't had, and no other call is using it.
unsafe fn engine<'a>(handle: jlong) -> &'a mut Engine {
    // SAFETY: the caller's promise.
    unsafe { &mut *(handle as *mut Engine) }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_create(
    mut env: JNIEnv,
    _class: JClass,
    width: jint,
    height: jint,
    flow_scale: jfloat,
    performance: jboolean,
    outputs: jint,
    shaders: JString,
    cache: JString,
) -> jlong {
    let mut text = |value: &JString| env.get_string(value).ok().map(|text| PathBuf::from(String::from(text)));
    let (Some(shaders), Some(cache)) = (text(&shaders), text(&cache)) else {
        throw(&mut env, "bad paths");
        return 0;
    };
    let quality = Quality { flow_scale: flow_scale.clamp(0.25, 1.0), performance: performance != 0, hdr: false, first_iteration: false };
    match Engine::new(width.max(64) as u32, height.max(64) as u32, quality, outputs.clamp(1, 64) as usize, &shaders, &cache) {
        Ok(engine) => Box::into_raw(Box::new(engine)) as jlong,
        Err(error) => {
            throw(&mut env, &error);
            0
        }
    }
}

/// The textures of the shared pictures: the inputs first, then the outputs.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_attach(mut env: JNIEnv, _class: JClass, handle: jlong) -> jintArray {
    // SAFETY: see `engine`.
    let textures = match unsafe { engine(handle) }.attach() {
        Ok(textures) => textures.into_iter().map(|texture| texture as jint).collect::<Vec<_>>(),
        Err(error) => {
            throw(&mut env, &error);
            return std::ptr::null_mut();
        }
    };
    let Ok(array) = env.new_int_array(textures.len() as i32) else { return std::ptr::null_mut() };
    if env.set_int_array_region(&array, 0, &textures).is_err() {
        return std::ptr::null_mut();
    }
    array.into_raw()
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_claim(mut env: JNIEnv, _class: JClass, handle: jlong, slot: jint) {
    // SAFETY: see `engine`.
    if let Err(error) = unsafe { engine(handle) }.claim(slot.max(0) as usize) {
        throw(&mut env, &error);
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_push(mut env: JNIEnv, _class: JClass, handle: jlong, slot: jint, prime: jboolean) -> jlong {
    // SAFETY: see `engine`.
    match unsafe { engine(handle) }.push((slot.max(0) as usize) % phone::INPUTS, prime != 0) {
        Ok(number) => number as jlong,
        Err(error) => {
            throw(&mut env, &error);
            -1
        }
    }
}

/// The output the frame is being drawn into, or -1 when none is free.
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_draw(mut env: JNIEnv, _class: JClass, handle: jlong, t: jfloat) -> jint {
    // SAFETY: see `engine`.
    match unsafe { engine(handle) }.draw(t.clamp(0.0, 1.0)) {
        Ok(slot) => slot.map_or(-1, |slot| slot as jint),
        Err(error) => {
            throw(&mut env, &error);
            -1
        }
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_ready(_env: JNIEnv, _class: JClass, handle: jlong, slot: jint) -> jboolean {
    // SAFETY: see `engine`.
    jboolean::from(unsafe { engine(handle) }.ready(slot.max(0) as usize))
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_give(_env: JNIEnv, _class: JClass, handle: jlong, slot: jint) {
    // SAFETY: see `engine`.
    unsafe { engine(handle) }.give(slot.max(0) as usize);
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_cut(_env: JNIEnv, _class: JClass, handle: jlong, number: jlong) -> jboolean {
    // SAFETY: see `engine`.
    jboolean::from(unsafe { engine(handle) }.cut(number.max(0) as u64))
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_detach(_env: JNIEnv, _class: JClass, handle: jlong) {
    // SAFETY: see `engine`.
    unsafe { engine(handle) }.detach();
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_grabberxsmooth_LsfgNative_close(_env: JNIEnv, _class: JClass, handle: jlong) {
    if handle != 0 {
        // SAFETY: `create` made it, and the caller uses it no more.
        drop(unsafe { Box::from_raw(handle as *mut Engine) });
    }
}

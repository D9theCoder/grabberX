//! The few EGL, OpenGL ES and hardware buffer calls that let the player's textures and Vulkan's images be one memory.
//! Every function here that touches OpenGL runs on the thread whose context is current.

use std::ffi::{CStr, c_char, c_void};

pub type Display = *mut c_void;
pub type Image = *mut c_void;
type Sync = *mut c_void;

/// `AHardwareBuffer_Desc` of `android/hardware_buffer.h`.
#[repr(C)]
struct BufferDesc {
    width: u32,
    height: u32,
    layers: u32,
    format: u32,
    usage: u64,
    stride: u32,
    reserved0: u32,
    reserved1: u64,
}

const R8G8B8A8_UNORM: u32 = 1;
const GPU_SAMPLED_IMAGE: u64 = 1 << 8;
const GPU_COLOR_OUTPUT: u64 = 1 << 9;
/// For a compute shader to write into it.
pub const GPU_DATA_BUFFER: u64 = 1 << 24;

const EGL_NONE: i32 = 0x3038;
const EGL_IMAGE_PRESERVED: i32 = 0x30D2;
const EGL_NATIVE_BUFFER_ANDROID: u32 = 0x3140;
const EGL_SYNC_NATIVE_FENCE_ANDROID: u32 = 0x3144;
const GL_TEXTURE_2D: u32 = 0x0DE1;
const GL_LINEAR: i32 = 0x2601;
const GL_CLAMP_TO_EDGE: i32 = 0x812F;

#[link(name = "android")]
unsafe extern "C" {
    fn AHardwareBuffer_allocate(desc: *const BufferDesc, out: *mut *mut c_void) -> i32;
    fn AHardwareBuffer_release(buffer: *mut c_void);
}

#[link(name = "EGL")]
unsafe extern "C" {
    fn eglGetCurrentDisplay() -> Display;
    fn eglGetProcAddress(name: *const c_char) -> *const c_void;
}

#[link(name = "GLESv2")]
unsafe extern "C" {
    fn glGenTextures(n: i32, textures: *mut u32);
    fn glDeleteTextures(n: i32, textures: *const u32);
    fn glBindTexture(target: u32, texture: u32);
    fn glTexParameteri(target: u32, name: u32, value: i32);
    fn glFlush();
    fn glFinish();
}

/// A buffer both graphics systems can use.
pub struct Buffer(pub *mut c_void);

impl Buffer {
    /// `more` is what Vulkan does with it beyond reading it, in the words of `AHardwareBuffer_UsageFlags`.
    pub fn new(width: u32, height: u32, more: u64) -> Result<Self, String> {
        let desc =
            BufferDesc { width, height, layers: 1, format: R8G8B8A8_UNORM, usage: GPU_SAMPLED_IMAGE | GPU_COLOR_OUTPUT | more, stride: 0, reserved0: 0, reserved1: 0 };
        let mut buffer = std::ptr::null_mut();
        // SAFETY: the description is whole, and the handle is only read when the call says it made one.
        let status = unsafe { AHardwareBuffer_allocate(&desc, &mut buffer) };
        if status != 0 || buffer.is_null() {
            return Err(format!("no memory for a {width}x{height} picture ({status})"));
        }
        Ok(Self(buffer))
    }
}

impl Drop for Buffer {
    fn drop(&mut self) {
        // SAFETY: this holds the one reference made by `new`.
        unsafe { AHardwareBuffer_release(self.0) };
    }
}

type GetClientBuffer = unsafe extern "C" fn(*const c_void) -> *mut c_void;
type CreateImage = unsafe extern "C" fn(Display, *mut c_void, u32, *mut c_void, *const i32) -> Image;
type DestroyImage = unsafe extern "C" fn(Display, Image) -> u32;
type CreateSync = unsafe extern "C" fn(Display, u32, *const i32) -> Sync;
type DestroySync = unsafe extern "C" fn(Display, Sync) -> u32;
type DupFence = unsafe extern "C" fn(Display, Sync) -> i32;
type TargetTexture = unsafe extern "C" fn(u32, Image);

#[derive(Clone, Copy)]
pub struct Egl {
    display: Display,
    client_buffer: GetClientBuffer,
    create_image: CreateImage,
    destroy_image: DestroyImage,
    create_sync: CreateSync,
    destroy_sync: DestroySync,
    dup_fence: DupFence,
    target_texture: TargetTexture,
}

/// # Safety
/// `F` must be the function pointer type of the extension function `name`.
unsafe fn load<F>(name: &CStr) -> Result<F, String> {
    // SAFETY: a plain lookup.
    let at = unsafe { eglGetProcAddress(name.as_ptr()) };
    if at.is_null() {
        return Err(format!("this phone lacks {}", name.to_string_lossy()));
    }
    // SAFETY: the caller names the right type, and a function pointer is the size of a data pointer here.
    Ok(unsafe { std::mem::transmute_copy::<*const c_void, F>(&at) })
}

impl Egl {
    pub fn current() -> Result<Self, String> {
        // SAFETY: each type matches the extension's declaration.
        unsafe {
            let display = eglGetCurrentDisplay();
            if display.is_null() {
                return Err("there is no OpenGL context on this thread".into());
            }
            Ok(Self {
                display,
                client_buffer: load(c"eglGetNativeClientBufferANDROID")?,
                create_image: load(c"eglCreateImageKHR")?,
                destroy_image: load(c"eglDestroyImageKHR")?,
                create_sync: load(c"eglCreateSyncKHR")?,
                destroy_sync: load(c"eglDestroySyncKHR")?,
                dup_fence: load(c"eglDupNativeFenceFDANDROID")?,
                target_texture: load(c"glEGLImageTargetTexture2DOES")?,
            })
        }
    }

    /// An OpenGL texture whose pixels are the buffer's.
    pub fn texture(&self, buffer: &Buffer) -> Result<(u32, Image), String> {
        let attributes = [EGL_IMAGE_PRESERVED, 1, EGL_NONE];
        // SAFETY: the buffer is alive, and the context is current on this thread.
        unsafe {
            let client = (self.client_buffer)(buffer.0);
            let image = (self.create_image)(self.display, std::ptr::null_mut(), EGL_NATIVE_BUFFER_ANDROID, client, attributes.as_ptr());
            if image.is_null() {
                return Err("OpenGL couldn't take a shared picture".into());
            }
            let mut texture = 0;
            glGenTextures(1, &mut texture);
            glBindTexture(GL_TEXTURE_2D, texture);
            for (name, value) in [(0x2801, GL_LINEAR), (0x2800, GL_LINEAR), (0x2802, GL_CLAMP_TO_EDGE), (0x2803, GL_CLAMP_TO_EDGE)] {
                glTexParameteri(GL_TEXTURE_2D, name, value);
            }
            (self.target_texture)(GL_TEXTURE_2D, image);
            glBindTexture(GL_TEXTURE_2D, 0);
            Ok((texture, image))
        }
    }

    pub fn forget(&self, texture: u32, image: Image) {
        // SAFETY: both were made by `texture`.
        unsafe {
            glDeleteTextures(1, &texture);
            (self.destroy_image)(self.display, image);
        }
    }

    /// A file descriptor that signals once everything drawn so far is on the buffers, or None after waiting for that
    /// here, on a driver that can't make one.
    pub fn fence(&self) -> Option<i32> {
        let attributes = [EGL_NONE];
        // SAFETY: the sync object is made, read and destroyed here.
        unsafe {
            let sync = (self.create_sync)(self.display, EGL_SYNC_NATIVE_FENCE_ANDROID, attributes.as_ptr());
            // The fence only gets a descriptor once its commands have been handed to the card.
            glFlush();
            let descriptor = if sync.is_null() { -1 } else { (self.dup_fence)(self.display, sync) };
            if !sync.is_null() {
                (self.destroy_sync)(self.display, sync);
            }
            if descriptor < 0 {
                glFinish();
                return None;
            }
            Some(descriptor)
        }
    }
}

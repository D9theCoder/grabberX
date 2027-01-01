//! The network as `core/pictures.cpp` gives it, for frames that are pictures on the card.

use std::ffi::{CStr, CString, c_char, c_int, c_void};
use std::path::Path;
use std::time::Duration;

use ash::vk;

use crate::model;

const ROOM: usize = 256;

/// The Vulkan device the network runs on. The same struct as in `core/pictures.cpp`.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Handles {
    pub instance: vk::Instance,
    pub physical: vk::PhysicalDevice,
    pub device: vk::Device,
    pub family: u32,
    /// Whether the driver shares pictures with OpenGL.
    pub shares: u32,
}

/// Where one of the network's planes lies. The same struct as in `core/pictures.cpp`.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Planes {
    pub buffer: vk::Buffer,
    pub offset: u64,
    pub size: u64,
    pub width: i32,
    pub height: i32,
    /// Numbers from one plane to the next.
    pub cstep: i32,
}

/// The programs around the network, in the order of `core/pictures.cpp`.
#[derive(Clone, Copy)]
pub enum Program {
    Shrink,
    Thumb,
    Blend,
}

unsafe extern "C" {
    fn pictures_open(graph: *const c_char, weights: *const u8, cache: *const c_char, handles: *mut Handles, error: *mut c_char, room: c_int) -> *mut c_void;
    #[allow(clippy::too_many_arguments)]
    fn pictures_room(engine: *mut c_void, slot: c_int, width: c_int, height: c_int, shorter: c_int, planes: *mut Planes, error: *mut c_char, room: c_int) -> bool;
    fn pictures_look(engine: *mut c_void, slot: c_int, error: *mut c_char, room: c_int) -> bool;
    fn pictures_find(engine: *mut c_void, before: c_int, after: c_int, t: f32, flow: *mut Planes, mask: *mut Planes, error: *mut c_char, room: c_int) -> bool;
    fn pictures_program(engine: *mut c_void, which: c_int, words: *mut u32, count: c_int, error: *mut c_char, room: c_int) -> c_int;
    fn pictures_submit(engine: *mut c_void, command: vk::CommandBuffer, fence: vk::Fence) -> vk::Result;
    fn pictures_rested(engine: *mut c_void) -> u64;
    fn pictures_remember(engine: *const c_void);
    fn pictures_close(engine: *mut c_void);
}

pub struct Network {
    engine: *mut c_void,
    pub handles: Handles,
}

// SAFETY: it has one owner, who calls it from one thread at a time. ncnn guards what several networks share.
unsafe impl Send for Network {}

fn checked(call: impl FnOnce(*mut c_char, c_int) -> bool) -> Result<(), String> {
    let mut error = [0; ROOM];
    if call(error.as_mut_ptr(), ROOM as c_int) {
        return Ok(());
    }
    // SAFETY: the C++ side always ends its text with a zero inside the room it is given.
    Err(unsafe { CStr::from_ptr(error.as_ptr()) }.to_string_lossy().into_owned())
}

impl Network {
    /// `cache` is a file for the card's compiled programs, made by `remember`.
    pub fn open(cache: &Path) -> Result<Self, String> {
        let graph = CString::new(model::GRAPH).map_err(|_| "the network's graph isn't text")?;
        let cache = CString::new(cache.to_str().unwrap_or_default()).map_err(|_| "bad cache path")?;
        let mut made = Self { engine: std::ptr::null_mut(), handles: Handles::default() };
        checked(|error, room| {
            // SAFETY: every pointer is to something that lives through the call; ncnn copies the weights to the card.
            made.engine = unsafe { pictures_open(graph.as_ptr(), model::WEIGHTS.0.as_ptr(), cache.as_ptr(), &mut made.handles, error, room) };
            !made.engine.is_null()
        })?;
        Ok(made)
    }

    /// Room in `slot`, 0 or 1, for a `width` by `height` frame as the network sees it with `shorter` pixels on its shorter side.
    pub fn room(&mut self, slot: usize, (width, height): (u32, u32), shorter: u32) -> Result<Planes, String> {
        let mut planes = Planes::default();
        // SAFETY: the engine is open.
        checked(|error, room| unsafe { pictures_room(self.engine, slot as c_int, width as c_int, height as c_int, shorter as c_int, &mut planes, error, room) })?;
        Ok(planes)
    }

    /// Finds the features of what was written into `slot`.
    pub fn look(&mut self, slot: usize) -> Result<(), String> {
        // SAFETY: the engine is open.
        checked(|error, room| unsafe { pictures_look(self.engine, slot as c_int, error, room) })
    }

    /// The motion and the mask for `t` between two slots, which stay until the next call.
    pub fn find(&mut self, before: usize, after: usize, t: f32) -> Result<(Planes, Planes), String> {
        let (mut flow, mut mask) = (Planes::default(), Planes::default());
        // SAFETY: the engine is open.
        checked(|error, room| unsafe { pictures_find(self.engine, before as c_int, after as c_int, t, &mut flow, &mut mask, error, room) })?;
        Ok((flow, mask))
    }

    pub fn program(&mut self, which: Program) -> Result<Vec<u32>, String> {
        let mut words = Vec::new();
        checked(|error, room| {
            // SAFETY: the engine is open, and it writes no more than there is room for.
            unsafe {
                let length = pictures_program(self.engine, which as c_int, std::ptr::null_mut(), 0, error, room);
                words = vec![0; length as usize];
                length > 0 && pictures_program(self.engine, which as c_int, words.as_mut_ptr(), length, error, room) == length
            }
        })?;
        Ok(words)
    }

    /// # Safety
    /// `command` is recorded for this device, and `fence` is unsignalled and not in use.
    pub unsafe fn submit(&self, command: vk::CommandBuffer, fence: vk::Fence) -> Result<(), String> {
        // SAFETY: the caller's promise.
        unsafe { pictures_submit(self.engine, command, fence) }.result().map_err(|error| format!("submit: {error:?}"))
    }

    /// How long the card was left alone on purpose since the last call. That is no part of what the work takes.
    pub fn rested(&mut self) -> Duration {
        // SAFETY: the engine is open.
        Duration::from_nanos(unsafe { pictures_rested(self.engine) })
    }

    pub fn remember(&self) {
        // SAFETY: the engine is open.
        unsafe { pictures_remember(self.engine) };
    }
}

impl Drop for Network {
    fn drop(&mut self) {
        if !self.engine.is_null() {
            // SAFETY: it was opened by `open`, and nothing uses it after this.
            unsafe { pictures_close(self.engine) };
        }
    }
}

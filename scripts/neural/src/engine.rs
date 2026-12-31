//! RIFE as `core/desktop.cpp` gives it: frames go in and come out as 8-bit YUV 4:2:0.

use std::ffi::{CStr, CString, c_char, c_int, c_void};
use std::path::Path;

use crate::model;

const ROOM: usize = 256;

unsafe extern "C" {
    fn neural_open(
        gpu: c_int,
        graph: *const c_char,
        weights: *const u8,
        cache: *const c_char,
        width: c_int,
        height: c_int,
        shorter: c_int,
        colour: *const f32,
        error: *mut c_char,
        room: c_int,
    ) -> *mut c_void;
    fn neural_push(engine: *mut c_void, yuv: *const u8, error: *mut c_char, room: c_int) -> bool;
    fn neural_draw(engine: *mut c_void, t: f32, yuv: *mut u8, error: *mut c_char, room: c_int) -> bool;
    fn neural_resize(engine: *mut c_void, shorter: c_int, error: *mut c_char, room: c_int) -> bool;
    fn neural_about(engine: *const c_void, width: *mut c_int, height: *mut c_int, card: *mut c_char, room: c_int);
    fn neural_close(engine: *mut c_void);
}

/// What turns brightness and colour difference into RGB: V into red, U and V out of green, U into blue.
pub fn colour(matrix: &str) -> Option<[f32; 4]> {
    match matrix {
        "bt709" => Some([1.5748, 0.1873, 0.4681, 1.8556]),
        "smpte170m" => Some([1.402, 0.3441, 0.7141, 1.772]),
        _ => None,
    }
}

pub fn frame_bytes(width: u32, height: u32) -> usize {
    let (width, height) = (width as usize, height as usize);
    width * height + 2 * (width / 2) * (height / 2)
}

/// The two frames last pushed, and what the network has seen in them.
pub struct Engine {
    engine: *mut c_void,
    bytes: usize,
}

fn said(error: &[c_char; ROOM]) -> String {
    // SAFETY: the C++ side always ends its text with a zero inside the room it is given.
    unsafe { CStr::from_ptr(error.as_ptr()) }.to_string_lossy().into_owned()
}

fn checked(call: impl FnOnce(*mut c_char, c_int) -> bool) -> Result<(), String> {
    let mut error = [0; ROOM];
    if call(error.as_mut_ptr(), ROOM as c_int) { Ok(()) } else { Err(said(&error)) }
}

impl Engine {
    /// `shorter` is how many pixels of the picture's shorter side the network looks for motion in. `cache` is a file for the
    /// card's compiled programs, made when it isn't there.
    pub fn open(gpu: i32, cache: Option<&Path>, (width, height): (u32, u32), shorter: u32, colour: [f32; 4]) -> Result<Self, String> {
        let graph = CString::new(model::GRAPH).map_err(|_| "the network's graph isn't text")?;
        let cache = CString::new(cache.and_then(Path::to_str).unwrap_or_default()).map_err(|_| "bad --cache")?;
        let mut error = [0; ROOM];
        // SAFETY: every pointer is to something that lives through the call; ncnn copies the weights to the card.
        let engine = unsafe {
            neural_open(
                gpu,
                graph.as_ptr(),
                model::WEIGHTS.0.as_ptr(),
                cache.as_ptr(),
                width as c_int,
                height as c_int,
                shorter as c_int,
                colour.as_ptr(),
                error.as_mut_ptr(),
                ROOM as c_int,
            )
        };
        if engine.is_null() { Err(said(&error)) } else { Ok(Self { engine, bytes: frame_bytes(width, height) }) }
    }

    pub fn push(&mut self, frame: &[u8]) -> Result<(), String> {
        assert_eq!(frame.len(), self.bytes);
        // SAFETY: the frame is as long as the engine reads.
        checked(|error, room| unsafe { neural_push(self.engine, frame.as_ptr(), error, room) })
    }

    /// The frame `t` of the way from the last frame but one to the last.
    pub fn draw(&mut self, t: f32) -> Result<Vec<u8>, String> {
        let mut frame = vec![0; self.bytes];
        // SAFETY: the frame is as long as the engine writes.
        checked(|error, room| unsafe { neural_draw(self.engine, t, frame.as_mut_ptr(), error, room) })?;
        Ok(frame)
    }

    /// Looks for motion at another size from now on. Opens nothing.
    pub fn resize(&mut self, shorter: u32) -> Result<(), String> {
        // SAFETY: the engine is open.
        checked(|error, room| unsafe { neural_resize(self.engine, shorter as c_int, error, room) })
    }

    /// The size the network works at, and the card's name.
    pub fn about(&self) -> (i32, i32, String) {
        let (mut width, mut height, mut card) = (0, 0, [0; ROOM]);
        // SAFETY: the engine is open, and the name is cut to its room.
        unsafe { neural_about(self.engine, &mut width, &mut height, card.as_mut_ptr(), ROOM as c_int) };
        (width, height, said(&card))
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        // SAFETY: it was opened by `open`, and nothing uses it after this.
        unsafe { neural_close(self.engine) };
    }
}

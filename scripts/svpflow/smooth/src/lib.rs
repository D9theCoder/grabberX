//! Drives open-svpflow's C API. The PC uses it through the `grabberx-smooth` program, the phone through JNI.

use std::ffi::{CStr, CString, c_char, c_void};
use std::path::Path;
use std::sync::{Mutex, PoisonError};

use libloading::Library;

#[cfg(target_os = "android")]
mod android;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct VideoInfo {
    pub format: i32,
    pub width: i32,
    pub height: i32,
    pub fps_num: i64,
    pub fps_den: i64,
    pub num_frames: i32,
}

/// Hands out 8-bit 4:2:0 frames as one packed buffer: Y, then U, then V.
pub trait Source: Send + Sync {
    /// Calls `with` with source frame `n`, or the nearest one still held.
    fn frame(&self, n: i64, with: &mut dyn FnMut(&[u8])) -> bool;
}

struct Feed {
    source: Box<dyn Source>,
    width: usize,
    height: usize,
}

type Read = unsafe extern "C" fn(*mut c_void, i32, *const *mut u8, *const isize) -> i32;
type Release = unsafe extern "C" fn(*mut c_void);
type Create = unsafe extern "C" fn(*const c_char) -> *mut c_void;
type MakeSource = unsafe extern "C" fn(*const c_void, *const VideoInfo, Read, Option<Release>, *mut c_void) -> *mut c_void;
type Smooth = unsafe extern "C" fn(*const c_void, *const c_void, *const c_char, *const c_char, *const c_char, i32) -> *mut c_void;
type SmoothNvof = unsafe extern "C" fn(*const c_void, *const c_void, *const c_char) -> *mut c_void;

struct Api {
    _library: Library,
    error: unsafe extern "C" fn() -> *const c_char,
    create: Create,
    destroy: unsafe extern "C" fn(*mut c_void),
    source: MakeSource,
    smooth: Smooth,
    nvof: Option<SmoothNvof>,
    info: unsafe extern "C" fn(*const c_void, *mut VideoInfo),
    free: unsafe extern "C" fn(*mut c_void),
    get: unsafe extern "C" fn(*const c_void, i32) -> *const c_void,
    data: unsafe extern "C" fn(*const c_void, i32) -> *const u8,
    stride: unsafe extern "C" fn(*const c_void, i32) -> isize,
    drop_frame: unsafe extern "C" fn(*const c_void),
    set_end: unsafe extern "C" fn(*const c_void, i32),
}

impl Api {
    /// Loaded once and kept for the life of the process. On Android, Rust's thread-locals in open-svpflow are pthread
    /// keys whose destructors live in its code, and any thread that called in (the player's GL thread, a render worker)
    /// runs them when it exits. Unloading the library when the last engine closed left those threads to jump into
    /// unmapped code a few seconds later. The library never unloads its own plugins either.
    fn shared(directory: Option<&Path>) -> Result<&'static Self, String> {
        static LOADED: Mutex<Option<&'static Api>> = Mutex::new(None);
        let mut loaded = LOADED.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(api) = *loaded {
            return Ok(api);
        }
        let api: &'static Self = Box::leak(Box::new(Self::load(directory)?));
        *loaded = Some(api);
        Ok(api)
    }

    fn load(directory: Option<&Path>) -> Result<Self, String> {
        let file = libloading::library_filename("open_svpflow");
        let path = directory.map_or_else(|| file.clone().into(), |directory| directory.join(&file));
        // SAFETY: the library is grabberX's own build of open-svpflow, with the signatures of open_svpflow.h.
        unsafe {
            let library = Library::new(&path).map_err(|error| format!("cannot load {}: {error}", path.display()))?;
            macro_rules! symbol {
                ($name:literal) => {
                    *library.get($name).map_err(|error| error.to_string())?
                };
            }
            Ok(Self {
                error: symbol!(b"osvp_error\0"),
                create: symbol!(b"osvp_create\0"),
                destroy: symbol!(b"osvp_destroy\0"),
                source: symbol!(b"osvp_source\0"),
                smooth: symbol!(b"osvp_smooth_fps\0"),
                nvof: library.get(b"osvp_smooth_fps_nvof\0").ok().map(|symbol| *symbol),
                info: symbol!(b"osvp_clip_info\0"),
                free: symbol!(b"osvp_clip_free\0"),
                get: symbol!(b"osvp_get_frame\0"),
                data: symbol!(b"osvp_frame_data\0"),
                stride: symbol!(b"osvp_frame_stride\0"),
                drop_frame: symbol!(b"osvp_frame_free\0"),
                set_end: symbol!(b"osvp_clip_set_end\0"),
                _library: library,
            })
        }
    }

    fn message(&self) -> String {
        // SAFETY: osvp_error returns a NUL-terminated string or null.
        unsafe {
            let text = (self.error)();
            if text.is_null() { "open-svpflow failed".into() } else { CStr::from_ptr(text).to_string_lossy().into_owned() }
        }
    }
}

#[derive(Clone)]
pub struct Options {
    pub super_opt: String,
    pub analyse_opt: String,
    pub smooth_opt: String,
    pub half_search: bool,
    /// Uses NVIDIA Optical Flow for the motion instead of the block search.
    pub nvof: bool,
}

pub struct Engine {
    api: &'static Api,
    context: *mut c_void,
    source: *mut c_void,
    clip: *mut c_void,
    info: VideoInfo,
}

// SAFETY: open-svpflow's clips may be read from several threads at once, and the engine never changes after `open`.
unsafe impl Send for Engine {}
unsafe impl Sync for Engine {}

unsafe extern "C" fn read(user: *mut c_void, n: i32, planes: *const *mut u8, strides: *const isize) -> i32 {
    // SAFETY: `user` is the Feed the source node owns until `release`, and the library passes three planes with their strides.
    let feed = unsafe { &*user.cast::<Feed>() };
    let (planes, strides) = unsafe { (std::slice::from_raw_parts(planes, 3), std::slice::from_raw_parts(strides, 3)) };
    let (width, height) = (feed.width, feed.height);
    let mut copy = |frame: &[u8]| {
        let mut offset = 0;
        for plane in 0..3 {
            let (w, h) = if plane == 0 { (width, height) } else { (width / 2, height / 2) };
            for row in 0..h {
                // SAFETY: each plane holds `h` rows of at least `w` bytes, `strides[plane]` apart.
                unsafe {
                    std::ptr::copy_nonoverlapping(frame.as_ptr().add(offset + row * w), planes[plane].offset(row as isize * strides[plane]), w);
                }
            }
            offset += w * h;
        }
    };
    i32::from(!feed.source.frame(i64::from(n), &mut copy))
}

/// The source node owns its Feed. open-svpflow's workers hold the node for frames they are still computing, so it can
/// outlive the engine that made it, and its reads with it; the library calls this once the last of them lets go.
unsafe extern "C" fn release(user: *mut c_void) {
    // SAFETY: `user` came from `Box::into_raw` in `Engine::open`, and the library releases a source once.
    drop(unsafe { Box::from_raw(user.cast::<Feed>()) });
}

pub fn frame_bytes(width: usize, height: usize) -> usize {
    width * height + 2 * (width / 2) * (height / 2)
}

impl Engine {
    /// `directory` holds the three libraries; `None` lets the system find them by name.
    pub fn open(directory: Option<&Path>, info: VideoInfo, source: Box<dyn Source>, options: &Options) -> Result<Self, String> {
        let api = Api::shared(directory)?;
        let text = |value: &str| CString::new(value).map_err(|_| "a parameter holds a zero byte".to_owned());
        let folder = directory.map(|path| text(&path.to_string_lossy())).transpose()?;
        let (super_opt, analyse_opt, smooth_opt) = (text(&options.super_opt)?, text(&options.analyse_opt)?, text(&options.smooth_opt)?);
        let feed = Box::new(Feed { source, width: info.width as usize, height: info.height as usize });
        // SAFETY: the pointers live through the calls. Once the source node exists it owns the Feed and frees it with
        // `release`; before that, the Feed is still this function's.
        unsafe {
            let context = (api.create)(folder.as_ref().map_or(std::ptr::null(), |folder| folder.as_ptr()));
            if context.is_null() {
                return Err(api.message());
            }
            let user = Box::into_raw(feed).cast();
            let input = (api.source)(context, &info, read, Some(release), user);
            if input.is_null() {
                let message = api.message();
                drop(Box::from_raw(user.cast::<Feed>()));
                (api.destroy)(context);
                return Err(message);
            }
            let clip = if options.nvof {
                match api.nvof {
                    Some(nvof) => nvof(context, input, smooth_opt.as_ptr()),
                    None => std::ptr::null_mut(),
                }
            } else {
                (api.smooth)(context, input, super_opt.as_ptr(), analyse_opt.as_ptr(), smooth_opt.as_ptr(), i32::from(options.half_search))
            };
            if clip.is_null() {
                let message = api.message();
                (api.free)(input);
                (api.destroy)(context);
                return Err(message);
            }
            let mut out = info;
            (api.info)(clip, &mut out);
            Ok(Self { api, context, source: input, clip, info: out })
        }
    }

    /// The smoothed stream: the same size, more frames.
    pub fn info(&self) -> VideoInfo {
        self.info
    }

    /// The library works ahead of the frame it is asked for, up to output frame `last`. A player that has only some of
    /// the source yet has to say so, or the frames worked ahead are drawn from stand-ins and kept.
    pub fn set_end(&self, last: i32) {
        // SAFETY: `clip` is live until `drop`, and the library clamps `last` to the clip.
        unsafe { (self.api.set_end)(self.clip, last) }
    }

    /// Fills `into` (packed 4:2:0) with output frame `n`.
    pub fn frame(&self, n: i32, into: &mut [u8]) -> Result<(), String> {
        let (width, height) = (self.info.width as usize, self.info.height as usize);
        if into.len() < frame_bytes(width, height) {
            return Err("the frame buffer is too small".into());
        }
        // SAFETY: the frame's planes hold the clip's size at the strides the library reports.
        unsafe {
            let frame = (self.api.get)(self.clip, n);
            if frame.is_null() {
                return Err(self.api.message());
            }
            let mut offset = 0;
            for plane in 0..3 {
                let (w, h) = if plane == 0 { (width, height) } else { (width / 2, height / 2) };
                let data = (self.api.data)(frame, plane);
                let stride = (self.api.stride)(frame, plane);
                for row in 0..h {
                    std::ptr::copy_nonoverlapping(data.offset(row as isize * stride), into.as_mut_ptr().add(offset + row * w), w);
                }
                offset += w * h;
            }
            (self.api.drop_frame)(frame);
        }
        Ok(())
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        // SAFETY: each handle was made by `open` and is freed once, clips before the context. Frames still being worked
        // on keep their nodes, and the source's Feed, until they finish.
        unsafe {
            (self.api.free)(self.clip);
            (self.api.free)(self.source);
            (self.api.destroy)(self.context);
        }
    }
}

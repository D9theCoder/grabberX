//! Throwaway: the phone's engine as RifeNative.kt uses it, without the app.
#[path = "../card.rs"]
mod card;
#[path = "../../../lsfg/src/cut.rs"]
mod cut;
#[path = "../../../lsfg/src/egl.rs"]
mod egl;
#[path = "../line.rs"]
mod line;
#[path = "../model.rs"]
mod model;
#[path = "../network.rs"]
mod network;
#[path = "../phone.rs"]
mod phone;
use std::ffi::c_void;
use std::path::Path;
use std::time::{Duration, Instant};
type P = *mut c_void;
#[link(name = "c++_static", kind = "static")]
unsafe extern "C" {}
#[link(name = "c++abi", kind = "static")]
unsafe extern "C" {}
#[link(name = "log")]
unsafe extern "C" {}
#[link(name = "EGL")]
unsafe extern "C" {
    fn eglGetDisplay(n: P) -> P;
    fn eglInitialize(d: P, a: *mut i32, b: *mut i32) -> u32;
    fn eglChooseConfig(d: P, a: *const i32, c: *mut P, n: i32, f: *mut i32) -> u32;
    fn eglCreateContext(d: P, c: P, s: P, a: *const i32) -> P;
    fn eglCreatePbufferSurface(d: P, c: P, a: *const i32) -> P;
    fn eglMakeCurrent(d: P, a: P, b: P, c: P) -> u32;
}
#[link(name = "GLESv2")]
unsafe extern "C" {
    fn glGenFramebuffers(n: i32, f: *mut u32);
    fn glBindFramebuffer(t: u32, f: u32);
    fn glFramebufferTexture2D(t: u32, a: u32, x: u32, tex: u32, l: i32);
    fn glCheckFramebufferStatus(t: u32) -> u32;
    fn glClearColor(r: f32, g: f32, b: f32, a: f32);
    fn glClear(m: u32);
    fn glEnable(c: u32);
    fn glDisable(c: u32);
    fn glScissor(x: i32, y: i32, w: i32, h: i32);
    fn glReadPixels(x: i32, y: i32, w: i32, h: i32, f: u32, t: u32, p: *mut c_void);
}
const W: i32 = 640;
const H: i32 = 360;
fn context(share: P) -> P {
    unsafe {
        let d = eglGetDisplay(std::ptr::null_mut());
        eglInitialize(d, std::ptr::null_mut(), std::ptr::null_mut());
        let (mut c, mut n) = (std::ptr::null_mut(), 0);
        eglChooseConfig(d, [0x3033, 1, 0x3040, 4, 0x3024, 8, 0x3023, 8, 0x3022, 8, 0x3021, 8, 0x3038].as_ptr(), &mut c, 1, &mut n);
        let x = eglCreateContext(d, c, share, [0x3098, 2, 0x3038].as_ptr());
        let s = eglCreatePbufferSurface(d, c, [0x3057, 16, 0x3056, 16, 0x3038].as_ptr());
        println!("egl {n} {x:?} current {}", eglMakeCurrent(d, s, s, x));
        x
    }
}
fn bind(tex: u32) {
    unsafe {
        let mut f = 0;
        glGenFramebuffers(1, &mut f);
        glBindFramebuffer(0x8D40, f);
        glFramebufferTexture2D(0x8D40, 0x8CE0, 0x0DE1, tex, 0);
        assert_eq!(glCheckFramebufferStatus(0x8D40), 0x8CD5);
    }
}
fn paint(tex: u32, k: i32) {
    bind(tex);
    unsafe {
        glClearColor(0.1, 0.2, 0.3, 1.0);
        glClear(0x4000);
        glEnable(0x0C11);
        glScissor(100 + 10 * k, 100, 120, 120);
        glClearColor(0.9, 0.8, 0.2, 1.0);
        glClear(0x4000);
        glDisable(0x0C11);
    }
}
fn play(name: &str, frames: i32) -> Result<(), String> {
    let started = Instant::now();
    // The app opens it on another thread than the player's.
    let made = std::thread::Builder::new().stack_size(1 << 20).spawn(|| phone::Engine::new((W as u32, H as u32), &[432, 360, 288, 224], 8, Path::new("/data/local/tmp/rife-programs.bin")).map(|e| Box::into_raw(Box::new(e)) as usize)).unwrap().join().unwrap()?;
    println!("{name}: opened in {:?}", started.elapsed());
    let engine = unsafe { &mut *(made as *mut phone::Engine) };
    engine.select(3);
    let textures = engine.attach()?;
    println!("{name}: {} textures", textures.len());
    for k in 0..frames {
        let input = (k % 5) as usize;
        engine.claim(input)?;
        paint(textures[input], k);
        engine.push(input, k == 0)?;
        if k == 0 { continue; }
        let out = engine.draw(0.5)?.ok_or("no output")?;
        let from = Instant::now();
        while !engine.ready(out) {
            if from.elapsed() > Duration::from_secs(60) { engine.claim(input)?; return Err("too slow".into()); }
            std::thread::sleep(Duration::from_millis(2));
        }
        bind(textures[5 + out]);
        let mut row = vec![0u8; (W * 4) as usize];
        unsafe { glReadPixels(0, 160, W, 1, 0x1908, 0x1401, row.as_mut_ptr().cast()) };
        let lit: Vec<usize> = (0..W as usize).filter(|&x| row[x * 4] > 128).collect();
        println!("{name}: frame {k} ready after {:?}, square {:?}..{:?}, wanted {}..{}", from.elapsed(), lit.first(), lit.last(), 95 + 10 * k, 214 + 10 * k);
        engine.give(out);
    }
    engine.detach();
    let made = made;
    std::thread::spawn(move || drop(unsafe { Box::from_raw(made as *mut phone::Engine) })).join().map_err(|_| "close")?;
    println!("{name}: closed");
    Ok(())
}
fn main() {
    context(std::ptr::null_mut());
    for round in 0..3 {
        if let Err(e) = play(&format!("round {round}"), 5) { println!("FAILED {e}"); std::process::exit(1); }
    }
    // Two at once, as when one video follows another.
    let two: Vec<_> = (0..2).map(|n| std::thread::spawn(move || { context(std::ptr::null_mut()); play(&format!("beside {n}"), 5) })).collect();
    for t in two { if let Err(e) = t.join().unwrap() { println!("FAILED {e}"); std::process::exit(1); } }
    println!("ALL DONE");
}

//! RIFE on the phone. `android.rs` is what Kotlin calls. What needs neither Android nor a graphics card is also built on a
//! PC, for its tests.

#![cfg(any(target_os = "android", test))]
#![cfg_attr(not(target_os = "android"), allow(dead_code))]

#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "android")]
mod card;
#[cfg(target_os = "android")]
#[path = "../../lsfg/src/cut.rs"]
mod cut;
#[cfg(target_os = "android")]
#[path = "../../lsfg/src/egl.rs"]
mod egl;
mod line;
#[cfg(target_os = "android")]
mod model;
#[cfg(target_os = "android")]
mod network;
#[cfg(target_os = "android")]
mod phone;

// The PC program's plain sums, so that they are tested without ncnn too.
#[cfg(test)]
mod pace;
#[cfg(test)]
mod timeline;
#[cfg(target_os = "android")]
mod try_it;

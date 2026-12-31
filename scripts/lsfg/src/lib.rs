//! LSFG on the phone. `android.rs` is what Kotlin calls. The parts that need neither Android nor a graphics card are
//! also built on a PC, for their tests.

#![cfg(any(target_os = "android", test))]
#![cfg_attr(not(target_os = "android"), allow(dead_code))]

#[cfg(target_os = "android")]
mod android;
mod bundle;
mod cut;
#[cfg(target_os = "android")]
mod egl;
mod frames;
mod import;
mod pe;
#[cfg(target_os = "android")]
mod phone;
mod plan;
#[cfg(feature = "vulkan")]
mod probe;
mod schedule;
mod spirv;
#[cfg(feature = "vulkan")]
mod stopwatch;
#[cfg(feature = "translate")]
mod translator;
#[cfg(feature = "vulkan")]
mod vulkan;

//! RIFE 4.22 lite, part of the program so there is nothing to fetch or lose, and what runs it.

// Named here, not in build.rs: what is named there reaches the library alone, not the two programs.
#[link(name = "neural_core", kind = "static")]
unsafe extern "C" {}
#[link(name = "ncnn", kind = "static")]
unsafe extern "C" {}
#[link(name = "glslang", kind = "static")]
unsafe extern "C" {}

pub const GRAPH: &str = include_str!(env!("NEURAL_GRAPH"));

/// ncnn reads the weights as whole numbers in place.
#[repr(align(16))]
pub struct Weights(pub [u8; include_bytes!(env!("NEURAL_WEIGHTS")).len()]);
pub static WEIGHTS: Weights = Weights(*include_bytes!(env!("NEURAL_WEIGHTS")));

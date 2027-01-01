//! Builds the C++ around ncnn and links ncnn itself, with the `ncnn` feature. `build.mjs` makes ncnn, fetches the weights
//! and says where both are.

fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    #[cfg(feature = "ncnn")]
    network();
}

#[cfg(feature = "ncnn")]
fn network() {
    use std::path::PathBuf;

    let folder = |name: &str| {
        println!("cargo::rerun-if-env-changed={name}");
        PathBuf::from(std::env::var_os(name).unwrap_or_else(|| panic!("{name} isn't set: build with scripts/neural/build.mjs")))
    };
    let (ncnn, model) = (folder("NEURAL_NCNN"), folder("NEURAL_MODEL"));
    let target = |name: &str| std::env::var(name).unwrap_or_default();
    let android = target("CARGO_CFG_TARGET_OS") == "android";
    println!("cargo::rerun-if-changed=core");
    println!("cargo::rerun-if-changed={}", ncnn.join("lib").display());
    // For `include_bytes!`, which takes no path made from another variable.
    for (name, file) in [("NEURAL_GRAPH", "flownet.param"), ("NEURAL_WEIGHTS", "flownet.bin")] {
        println!("cargo::rerun-if-changed={}", model.join(file).display());
        println!("cargo::rustc-env={name}={}", model.join(file).display());
    }

    let mut build = cc::Build::new();
    build.cpp(true).std("c++17").opt_level(2).define("NDEBUG", None).include(ncnn.join("include").join("ncnn")).include("core").warnings(false);
    for file in ["network", "constant", "gather", "warp", "desktop", "pictures"] {
        build.file(format!("core/{file}.cpp"));
    }
    if target("CARGO_CFG_TARGET_ENV") == "msvc" {
        build.flag("/EHsc").define("NOMINMAX", None).static_crt(true);
    }
    if android {
        // ncnn is built without them, and its classes are extended here.
        build.flag("-fno-rtti");
        // Part of the library, because the app carries no C++ runtime for it.
        build.cpp_link_stdlib("c++_static");
        println!("cargo::rustc-link-lib=static=c++abi");
        for name in ["android", "log", "vulkan"] {
            println!("cargo::rustc-link-lib={name}");
        }
    }
    build.compile("neural_core");

    // `src/model.rs` names what is taken from there.
    println!("cargo::rustc-link-search=native={}", ncnn.join("lib").display());
}

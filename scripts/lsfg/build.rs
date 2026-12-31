//! Builds dxbc-spirv and its bridge into the phone's library, with the `translate` feature. `build.mjs` fetches the source
//! and names the compiler.

fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    #[cfg(feature = "translate")]
    translate();
}

#[cfg(feature = "translate")]
fn translate() {
    use std::path::{Path, PathBuf};

    let source = std::env::var_os("DXBC_SPIRV").map_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../../build/lsfg/dxbc-spirv"), PathBuf::from);
    let headers = source.join("submodules/spirv_headers/include");
    assert!(headers.join("spirv/unified1/spirv.hpp").is_file(), "{} has no dxbc-spirv: scripts/lsfg/build.mjs fetches it", source.display());
    println!("cargo::rerun-if-env-changed=DXBC_SPIRV");
    println!("cargo::rerun-if-changed={}", source.display());
    println!("cargo::rerun-if-changed=translate");

    let mut files = vec![PathBuf::from("translate/bridge.cpp")];
    for folder in ["dxbc", "ir", "ir/passes", "spirv", "util"] {
        let listed = std::fs::read_dir(source.join(folder)).expect("a folder of dxbc-spirv");
        files.extend(listed.map(|entry| entry.expect("a file of dxbc-spirv").path()).filter(|path| path.extension().is_some_and(|kind| kind == "cpp")));
    }
    // So that the same source gives the same library.
    files.sort();
    let mut build = cc::Build::new();
    build
        .cpp(true)
        .std("c++17")
        // Too slow to wait for on a phone otherwise, also in a debug build.
        .opt_level(2)
        .define("NDEBUG", None)
        .define("DXBC_SPV_ENABLE_SM5", None)
        .define("DXBC_SPV_ENABLE_SPIRV", None)
        .include(&source)
        .include(&headers)
        .warnings(false)
        .files(files);
    let target = |name: &str| std::env::var(name).unwrap_or_default();
    if target("CARGO_CFG_TARGET_ENV") == "msvc" {
        build.flag("/EHsc");
    }
    if target("CARGO_CFG_TARGET_OS") == "android" {
        // Part of the library, because the app carries no C++ runtime for it.
        build.cpp_link_stdlib("c++_static");
        println!("cargo::rustc-link-lib=static=c++abi");
    }
    build.compile("lsfg_translate");
}

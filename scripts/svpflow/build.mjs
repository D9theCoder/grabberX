// Builds open-svpflow and grabberX's small driver for it from a pinned commit.
//   node scripts/svpflow/build.mjs             the PC's build, into build/svpflow/bin
//   node scripts/svpflow/build.mjs --android   the phone's libraries, into the smooth-motion module
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ANDROID_TARGET, androidEnv, androidLinker, buildOnce, fetchPinned, inputsOf, installJniLibs, root, run, windows } from "../native/build.mjs";

const REPOSITORY = "https://github.com/Z1xus/open-svpflow.git";
const COMMIT = "badc0debd33fe4034d0557bc736b9e0b7cfaf784";

const here = dirname(fileURLToPath(import.meta.url));
const work = join(root, "build", "svpflow");
const source = join(work, "src");

/** Each edit must still match: a new commit that moved the code has to be looked at, not silently skipped. */
const PATCHES = [
  {
    // NVIDIA Optical Flow is in the plugin but not in the C API.
    file: "crates/svpflow-capi/src/lib.rs",
    edits: [
      [
        "#[unsafe(no_mangle)]\npub unsafe extern \"C\" fn osvp_smooth_fps_blend(",
        "#[unsafe(no_mangle)]\npub unsafe extern \"C\" fn osvp_smooth_fps_nvof(\n    context: *const Context,\n    source: *const Clip,\n    smooth_opt: *const c_char,\n) -> *mut Clip {\n    let (host, source) = unsafe { (&(*context).0, &(*source).node) };\n    let mut input = Map::default();\n    input.set(c\"clip\", Value::Node(Arc::clone(source)));\n    input.set(c\"opt\", Value::Data(unsafe { text(smooth_opt) }));\n    finish(host, c\"SmoothFps_NVOF\", Ok(input))\n}\n\n#[unsafe(no_mangle)]\npub unsafe extern \"C\" fn osvp_smooth_fps_blend(",
      ],
    ],
  },
  // Android is Linux underneath, but Rust names it apart and its OpenCL library has no version suffix.
  {
    file: "crates/svpflow-host/src/context.rs",
    edits: [
      ["any(target_os = \"linux\", target_os = \"macos\", target_os = \"windows\")", "any(target_os = \"android\", target_os = \"linux\", target_os = \"macos\", target_os = \"windows\")"],
      ["#[cfg(target_os = \"linux\")]", "#[cfg(any(target_os = \"linux\", target_os = \"android\"))]"],
    ],
  },
  {
    file: "crates/svpflow-capi/src/host.rs",
    edits: [
      ["#[cfg(target_os = \"linux\")]\nfn memory()", "#[cfg(any(target_os = \"linux\", target_os = \"android\"))]\nfn memory()"],
      ["#[cfg(not(any(target_os = \"linux\", windows, target_os = \"macos\")))]", "#[cfg(not(any(target_os = \"android\", target_os = \"linux\", windows, target_os = \"macos\")))]"],
    ],
  },
  {
    file: "crates/svpflow-host/src/opencl.rs",
    edits: [["\"libOpenCL.so.1\"", "if cfg!(target_os = \"android\") { \"libOpenCL.so\" } else { \"libOpenCL.so.1\" }"]],
  },
  {
    // The motion search passes its header's address as a signed number, and Android tags heap addresses in the top
    // byte, so every one reads as negative there. Refusing those meant smooth motion never started on such a phone.
    file: "crates/svpflow2/src/metadata.rs",
    edits: [["    let Ok(address) = usize::try_from(handle) else {\n        return VectorRecord::Invalid;\n    };\n", "    let address = handle as usize;\n"]],
  },
];

/**
 * Leaves the source at the pinned commit plus PATCHES. A file that already reads right is not written again: cargo
 * rebuilds whatever is newer than its last build, and rewriting the patched files cost about 30 s on every run.
 */
function fetchSource() {
  fetchPinned(source, REPOSITORY, COMMIT);
  const patched = PATCHES.map(({ file }) => file);
  run("git", ["checkout", "-q", "--force", "--", ".", ...patched.map((file) => `:(exclude)${file}`)], { cwd: source });
  for (const { file, edits } of PATCHES) {
    let text = execFileSync("git", ["show", `HEAD:${file}`], { cwd: source, maxBuffer: 64 * 1024 * 1024 }).toString().replaceAll("\r\n", "\n");
    for (const [from, to] of edits) {
      if (!text.includes(from)) throw new Error(`patch no longer fits ${file}: ${from.slice(0, 60)}`);
      text = text.replaceAll(from, to);
    }
    const path = join(source, file);
    if (!existsSync(path) || readFileSync(path, "utf8") !== text) writeFileSync(path, text);
  }
}

const library = (name, platform) => (platform === "windows" ? `${name}.dll` : `lib${name}.${platform === "mac" ? "dylib" : "so"}`);
const LIBRARIES = ["open_svpflow", "svpflow1_vs", "svpflow2_vs"];
const PACKAGES = ["-p", "svpflow1", "-p", "svpflow2", "-p", "svpflow-capi"];

function buildDesktop() {
  const platform = windows ? "windows" : process.platform === "darwin" ? "mac" : "linux";
  const libsTarget = join(work, "target-libs");
  const smoothTarget = join(work, "target-smooth");
  run("cargo", ["build", "--release", "--locked", ...PACKAGES], { cwd: source, env: { ...process.env, CARGO_TARGET_DIR: libsTarget } });
  run("cargo", ["build", "--release", "--locked", "--manifest-path", join(here, "smooth", "Cargo.toml"), "--bin", "grabberx-smooth"], {
    env: { ...process.env, CARGO_TARGET_DIR: smoothTarget },
  });
  const bin = join(work, "bin");
  mkdirSync(bin, { recursive: true });
  for (const name of LIBRARIES) copyFileSync(join(libsTarget, "release", library(name, platform)), join(bin, library(name, platform)));
  const program = windows ? "grabberx-smooth.exe" : "grabberx-smooth";
  copyFileSync(join(smoothTarget, "release", program), join(bin, program));
  copyFileSync(join(source, "LICENSE"), join(bin, "LICENSE.open-svpflow.txt"));
  console.log(`open-svpflow built into ${bin}`);
  return [...LIBRARIES.map((name) => library(name, platform)), program, "LICENSE.open-svpflow.txt"].map((name) => join(bin, name));
}

function buildAndroid() {
  const env = androidEnv();
  const libsTarget = join(work, "target-libs");
  const smoothTarget = join(work, "target-smooth");
  run("rustup", ["target", "add", ANDROID_TARGET], { cwd: source });
  run("rustup", ["target", "add", ANDROID_TARGET], { cwd: here });
  run("cargo", ["build", "--release", "--locked", "--target", ANDROID_TARGET, ...PACKAGES], { cwd: source, env: { ...env, CARGO_TARGET_DIR: libsTarget } });
  run("cargo", ["build", "--release", "--locked", "--target", ANDROID_TARGET, "--manifest-path", join(here, "smooth", "Cargo.toml"), "--lib"], {
    env: { ...env, CARGO_TARGET_DIR: smoothTarget },
  });
  const made = installJniLibs([
    ...LIBRARIES.map((name) => join(libsTarget, ANDROID_TARGET, "release", library(name, "linux"))),
    join(smoothTarget, ANDROID_TARGET, "release", "libgrabberx_smooth.so"),
  ]);
  console.log(`Phone libraries built into ${dirname(made[0])}`);
  return made;
}

const android = process.argv.includes("--android");
buildOnce(join(work, `${android ? "android" : "desktop"}.stamp.json`), inputsOf(here, android ? [androidLinker()] : [process.platform]), () => {
  fetchSource();
  return android ? buildAndroid() : buildDesktop();
});

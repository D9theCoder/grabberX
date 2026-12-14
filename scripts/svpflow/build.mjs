// Builds open-svpflow and grabberX's small driver for it from a pinned commit.
//   node scripts/svpflow/build.mjs             the PC's build, into build/svpflow/bin
//   node scripts/svpflow/build.mjs --android   the phone's libraries, into the smooth-motion module
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPOSITORY = "https://github.com/Z1xus/open-svpflow.git";
const COMMIT = "badc0debd33fe4034d0557bc736b9e0b7cfaf784";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const work = join(root, "build", "svpflow");
const source = join(work, "src");
const windows = process.platform === "win32";

const run = (command, args, options = {}) => execFileSync(command, args, { stdio: "inherit", ...options });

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

function fetchSource() {
  if (!existsSync(join(source, ".git"))) {
    mkdirSync(source, { recursive: true });
    run("git", ["init", "-q"], { cwd: source });
    run("git", ["remote", "add", "origin", REPOSITORY], { cwd: source });
  }
  const head = () => {
    try {
      return execFileSync("git", ["rev-parse", "HEAD"], { cwd: source, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    } catch {
      return "";
    }
  };
  if (head() !== COMMIT) {
    run("git", ["fetch", "-q", "--depth", "1", "origin", COMMIT], { cwd: source });
    run("git", ["checkout", "-q", "--force", "FETCH_HEAD"], { cwd: source });
  }
  if (head() !== COMMIT) throw new Error("open-svpflow is not at the pinned commit");
  run("git", ["checkout", "-q", "--force", "--", "."], { cwd: source });
  for (const { file, edits } of PATCHES) {
    const path = join(source, file);
    let text = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
    for (const [from, to] of edits) {
      if (!text.includes(from)) throw new Error(`patch no longer fits ${file}: ${from.slice(0, 60)}`);
      text = text.replaceAll(from, to);
    }
    writeFileSync(path, text);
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
  run("cargo", ["build", "--release", "--manifest-path", join(here, "smooth", "Cargo.toml"), "--bin", "grabberx-smooth"], {
    env: { ...process.env, CARGO_TARGET_DIR: smoothTarget },
  });
  const bin = join(work, "bin");
  mkdirSync(bin, { recursive: true });
  for (const name of LIBRARIES) copyFileSync(join(libsTarget, "release", library(name, platform)), join(bin, library(name, platform)));
  const program = windows ? "grabberx-smooth.exe" : "grabberx-smooth";
  copyFileSync(join(smoothTarget, "release", program), join(bin, program));
  copyFileSync(join(source, "LICENSE"), join(bin, "LICENSE.open-svpflow.txt"));
  console.log(`open-svpflow built into ${bin}`);
}

function androidLinker() {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || (windows ? join(process.env.LOCALAPPDATA ?? "", "Android", "Sdk") : join(homedir(), "Android", "Sdk"));
  const ndks = process.env.ANDROID_NDK_HOME ? [process.env.ANDROID_NDK_HOME] : readdirSync(join(sdk, "ndk")).sort().reverse().map((version) => join(sdk, "ndk", version));
  const host = windows ? "windows-x86_64" : process.platform === "darwin" ? "darwin-x86_64" : "linux-x86_64";
  for (const ndk of ndks) {
    const linker = join(ndk, "toolchains", "llvm", "prebuilt", host, "bin", `aarch64-linux-android29-clang${windows ? ".cmd" : ""}`);
    if (existsSync(linker)) return linker;
  }
  throw new Error("The Android NDK was not found. Set ANDROID_NDK_HOME.");
}

function buildAndroid() {
  const target = "aarch64-linux-android";
  const env = {
    ...process.env,
    CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER: androidLinker(),
    // Android 15 phones may use 16 KB memory pages.
    CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS: "-C link-arg=-Wl,-z,max-page-size=16384",
  };
  const libsTarget = join(work, "target-libs");
  const smoothTarget = join(work, "target-smooth");
  run("rustup", ["target", "add", target], { cwd: source });
  run("rustup", ["target", "add", target], { cwd: here });
  run("cargo", ["build", "--release", "--locked", "--target", target, ...PACKAGES], { cwd: source, env: { ...env, CARGO_TARGET_DIR: libsTarget } });
  run("cargo", ["build", "--release", "--target", target, "--manifest-path", join(here, "smooth", "Cargo.toml"), "--lib"], {
    env: { ...env, CARGO_TARGET_DIR: smoothTarget },
  });
  const jni = join(root, "apps", "mobile", "modules", "smooth-motion", "android", "src", "main", "jniLibs", "arm64-v8a");
  mkdirSync(jni, { recursive: true });
  for (const name of LIBRARIES) copyFileSync(join(libsTarget, target, "release", library(name, "linux")), join(jni, library(name, "linux")));
  copyFileSync(join(smoothTarget, target, "release", "libgrabberx_smooth.so"), join(jni, "libgrabberx_smooth.so"));
  console.log(`Phone libraries built into ${jni}`);
}

fetchSource();
if (process.argv.includes("--android")) buildAndroid();
else buildDesktop();

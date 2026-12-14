// Builds grabberX's LSFG programs. Nothing of Lossless Scaling goes into either: they read the user's own Lossless.dll
// when they run.
//   node scripts/lsfg/build.mjs             the PC's helper and shader translator, into build/lsfg/bin (Windows only)
//   node scripts/lsfg/build.mjs --android   the phone's library, into the smooth-motion module
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// DXBC to SPIR-V (MIT), for the phone's Vulkan.
const REPOSITORY = "https://github.com/doitsujin/dxbc-spirv.git";
const COMMIT = "2ecf5bc90a18faf8ed54d2e54f5bb973fdfc445f";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const work = join(root, "build", "lsfg");
const source = join(work, "dxbc-spirv");
const windows = process.platform === "win32";

const run = (command, args, options = {}) => execFileSync(command, args, { stdio: "inherit", ...options });
const read = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();

function fetchTranslatorSource() {
  if (!existsSync(join(source, ".git"))) {
    mkdirSync(source, { recursive: true });
    run("git", ["init", "-q"], { cwd: source });
    run("git", ["remote", "add", "origin", REPOSITORY], { cwd: source });
  }
  const head = () => {
    try {
      return read("git", ["rev-parse", "HEAD"], source);
    } catch {
      return "";
    }
  };
  if (head() !== COMMIT) {
    run("git", ["fetch", "-q", "--depth", "1", "origin", COMMIT], { cwd: source });
    run("git", ["checkout", "-q", "--force", "FETCH_HEAD"], { cwd: source });
  }
  if (head() !== COMMIT) throw new Error("dxbc-spirv is not at the pinned commit");
  run("git", ["submodule", "update", "-q", "--init", "--depth", "1", "submodules/spirv_headers"], { cwd: source });
}

/** The script that readies a command prompt for Microsoft's compiler, wherever Visual Studio is. */
function vcvars() {
  const vswhere = join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe");
  const found = existsSync(vswhere) ? read(vswhere, ["-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"]) : "";
  const script = found && join(found, "VC", "Auxiliary", "Build", "vcvars64.bat");
  if (!script || !existsSync(script)) throw new Error("Visual Studio's C++ tools were not found.");
  return script;
}

function buildTranslator(bin) {
  const objects = join(work, "obj");
  mkdirSync(objects, { recursive: true });
  const sources = ["dxbc", "ir", join("ir", "passes"), "spirv", "util"].flatMap((folder) =>
    readdirSync(join(source, folder))
      .filter((name) => name.endsWith(".cpp"))
      .map((name) => join(source, folder, name)),
  );
  const program = join(bin, "grabberx-lsfg-translate.exe");
  // A response file, because the list of sources is longer than a command line may be.
  const options = [
    "/nologo", "/std:c++17", "/O2", "/EHsc", "/MP", "/w", "/MT",
    "/DDXBC_SPV_ENABLE_SM5", "/DDXBC_SPV_ENABLE_SPIRV",
    `/I"${source}"`, `/I"${join(source, "submodules", "spirv_headers", "include")}"`,
    `/Fe:"${program}"`,
    `"${join(here, "translate", "translate.cpp")}"`,
    ...sources.map((file) => `"${file}"`),
  ];
  writeFileSync(join(objects, "cl.rsp"), options.join("\n"));
  writeFileSync(join(objects, "build.cmd"), `@echo off\r\ncall "${vcvars()}" >nul\r\nif errorlevel 1 exit /b 1\r\ncl @cl.rsp\r\n`);
  // Named with its folder: some Windows setups don't look for programs in the current one.
  run("cmd", ["/d", "/c", ".\\build.cmd"], { cwd: objects });
}

function buildDesktop() {
  if (!windows) throw new Error("LSFG runs on Windows: Lossless Scaling's shaders are DirectX's.");
  const target = join(work, "target");
  run("cargo", ["build", "--release", "--locked", "--manifest-path", join(here, "Cargo.toml"), "--bin", "grabberx-lsfg"], {
    env: { ...process.env, CARGO_TARGET_DIR: target },
  });
  const bin = join(work, "bin");
  mkdirSync(bin, { recursive: true });
  copyFileSync(join(target, "release", "grabberx-lsfg.exe"), join(bin, "grabberx-lsfg.exe"));
  fetchTranslatorSource();
  buildTranslator(bin);
  copyFileSync(join(here, "LICENSE.lsfg-vk.txt"), join(bin, "LICENSE.lsfg-vk.txt"));
  copyFileSync(join(source, "LICENSE"), join(bin, "LICENSE.dxbc-spirv.txt"));
  console.log(`LSFG built into ${bin}`);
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
  const triple = "aarch64-linux-android";
  const target = join(work, "target");
  run("rustup", ["target", "add", triple], { cwd: here });
  run("cargo", ["build", "--release", "--locked", "--target", triple, "--manifest-path", join(here, "Cargo.toml"), "--lib", "--features", "vulkan"], {
    env: {
      ...process.env,
      CARGO_TARGET_DIR: target,
      CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER: androidLinker(),
      // Android 15 phones may use 16 KB memory pages.
      CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS: "-C link-arg=-Wl,-z,max-page-size=16384",
    },
  });
  const jni = join(root, "apps", "mobile", "modules", "smooth-motion", "android", "src", "main", "jniLibs", "arm64-v8a");
  mkdirSync(jni, { recursive: true });
  copyFileSync(join(target, triple, "release", "libgrabberx_lsfg.so"), join(jni, "libgrabberx_lsfg.so"));
  console.log(`The phone's LSFG library built into ${jni}`);
}

if (process.argv.includes("--android")) buildAndroid();
else buildDesktop();

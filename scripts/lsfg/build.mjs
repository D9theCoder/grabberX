// Builds grabberX's LSFG programs. Nothing of Lossless Scaling goes into either: they read the user's own Lossless.dll
// when they run.
//   node scripts/lsfg/build.mjs             the PC's helper and shader translator, into build/lsfg/bin (Windows only)
//   node scripts/lsfg/build.mjs --android   the phone's library, with a translator of its own, into the smooth-motion module
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ANDROID_TARGET, androidEnv, androidLinker, buildOnce, fetchPinned, inputsOf, installJniLibs, read, root, run, windows } from "../native/build.mjs";

// DXBC to SPIR-V (MIT), for the phone's Vulkan.
const REPOSITORY = "https://github.com/doitsujin/dxbc-spirv.git";
const COMMIT = "2ecf5bc90a18faf8ed54d2e54f5bb973fdfc445f";

const here = dirname(fileURLToPath(import.meta.url));
const work = join(root, "build", "lsfg");
const source = join(work, "dxbc-spirv");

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
  // cl compiles every source each time (about 15 s), so a translator built from the same inputs is kept.
  const hash = createHash("sha256").update(COMMIT).update(options.join("\n"));
  for (const file of ["translate.cpp", "convert.h"]) hash.update(readFileSync(join(here, "translate", file)));
  const inputs = hash.digest("hex");
  const stamp = join(objects, "inputs.sha256");
  if (existsSync(program) && existsSync(stamp) && readFileSync(stamp, "utf8") === inputs) return;
  rmSync(stamp, { force: true });
  writeFileSync(join(objects, "cl.rsp"), options.join("\n"));
  writeFileSync(join(objects, "build.cmd"), `@echo off\r\ncall "${vcvars()}" >nul\r\nif errorlevel 1 exit /b 1\r\ncl @cl.rsp\r\n`);
  // Named with its folder: some Windows setups don't look for programs in the current one.
  run("cmd", ["/d", "/c", ".\\build.cmd"], { cwd: objects });
  writeFileSync(stamp, inputs);
}

function fetchTranslator() {
  fetchPinned(source, REPOSITORY, COMMIT);
  run("git", ["submodule", "update", "-q", "--init", "--depth", "1", "submodules/spirv_headers"], { cwd: source });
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
  fetchTranslator();
  buildTranslator(bin);
  copyFileSync(join(here, "LICENSE.lsfg-vk.txt"), join(bin, "LICENSE.lsfg-vk.txt"));
  copyFileSync(join(source, "LICENSE"), join(bin, "LICENSE.dxbc-spirv.txt"));
  console.log(`LSFG built into ${bin}`);
  return ["grabberx-lsfg.exe", "grabberx-lsfg-translate.exe", "LICENSE.lsfg-vk.txt", "LICENSE.dxbc-spirv.txt"].map((name) => join(bin, name));
}

function buildAndroid() {
  const target = join(work, "target");
  fetchTranslator();
  run("rustup", ["target", "add", ANDROID_TARGET], { cwd: here });
  const linker = androidLinker();
  run("cargo", ["build", "--release", "--locked", "--target", ANDROID_TARGET, "--manifest-path", join(here, "Cargo.toml"), "--lib", "--features", "vulkan,translate"], {
    env: {
      ...androidEnv(),
      CARGO_TARGET_DIR: target,
      DXBC_SPIRV: source,
      CXX_aarch64_linux_android: linker.replace(/clang(\.cmd)?$/, "clang++$1"),
      AR_aarch64_linux_android: join(dirname(linker), `llvm-ar${windows ? ".exe" : ""}`),
    },
  });
  const made = installJniLibs([join(target, ANDROID_TARGET, "release", "libgrabberx_lsfg.so")]);
  console.log(`The phone's LSFG library built into ${dirname(made[0])}`);
  return made;
}

const android = process.argv.includes("--android");
buildOnce(join(work, `${android ? "android" : "desktop"}.stamp.json`), inputsOf(here, android ? [androidLinker()] : [process.platform]), android ? buildAndroid : buildDesktop);

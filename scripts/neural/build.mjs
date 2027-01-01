// Builds grabberX's RIFE engine: the network RIFE 4.22 lite (MIT) on ncnn (BSD), with the weights inside what is built.
//   node scripts/neural/build.mjs             the PC's helper, into build/neural/bin (Windows only)
//   node scripts/neural/build.mjs --android   the phone's library, into the smooth-motion module
//   … --prepare                               only what `cargo test --features ncnn` needs: ncnn and the weights
//   … --prepare --phone-network               the same with the network as the phone has it, to try on a PC
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pinned, sha256 } from "../download.mjs";
import { forPhone } from "./fold.mjs";
import { lowerPriority, PRIORITY } from "./priority.mjs";
import { WAITS, withoutWaits } from "./waits.mjs";
import { ANDROID_TARGET, androidEnv, androidLinker, buildOnce, fetchPinned, inputsOf, installJniLibs, read, root, run, windows } from "../native/build.mjs";

const NCNN = "https://github.com/Tencent/ncnn.git";
/** The release 20261020. */
const NCNN_COMMIT = "7e36d25cb153092ba87a60530455c7376fedf452";

/** RIFE 4.22 lite as ncnn reads it. The weights are RIFE's own, which its authors give under the MIT licence too. */
const MODEL = "https://raw.githubusercontent.com/TNTwise/rife-ncnn-vulkan/13338e38debe2e400b3eeecf6792312d01a692f9";
const MODEL_FILES = [
  ["models/rife-v4.22-lite/flownet.param", "flownet.param", "091119e19a5891a5477de8f90b3c9e979baece5ee57c27d4e4138a6cc2552cc3"],
  ["models/rife-v4.22-lite/flownet.bin", "flownet.bin", "792da5d62937199886bf8bb781ab8e0eddf663854d57e4a43cd7b32e4e81b29b"],
];

/** What the network is made of, and what ncnn makes of those itself. Every other layer is left out. */
const LAYERS = new Set([
  "BinaryOp", "Cast", "Clip", "Concat", "Convolution", "Crop", "Deconvolution", "Eltwise", "Flatten", "InnerProduct", "Input", "Interp",
  "MemoryData", "Packing", "Padding", "PixelShuffle", "ReLU", "Reshape", "Sigmoid", "Slice", "Split",
]);

const here = dirname(fileURLToPath(import.meta.url));
const work = join(root, "build", "neural");
const source = join(work, "ncnn");
const fetched = join(work, "model");

const android = process.argv.includes("--android");
const prepareOnly = process.argv.includes("--prepare");
/** The phone has the same network in fewer programs (`fold.mjs`). The PC's copies are named after the one it has. */
const phoneNetwork = android || process.argv.includes("--phone-network");
const model = phoneNetwork ? join(work, "model-phone") : fetched;

async function fetchModel() {
  mkdirSync(fetched, { recursive: true });
  for (const [path, name, hash] of MODEL_FILES) {
    const file = join(fetched, name);
    if (existsSync(file) && sha256(readFileSync(file)) === hash) continue;
    writeFileSync(file, await pinned(`${MODEL}/${path}`, undefined, hash, `RIFE's ${name} does not match the pinned SHA-256.`));
  }
  if (!phoneNetwork) return;
  mkdirSync(model, { recursive: true });
  const made = forPhone(readFileSync(join(fetched, "flownet.param"), "utf8"), readFileSync(join(fetched, "flownet.bin")));
  writeFileSync(join(model, "flownet.param"), made.graph);
  writeFileSync(join(model, "flownet.bin"), made.weights);
}

/** CMake from the path, as on GitHub's machines, or the one that comes with Android Studio. */
function cmake() {
  try {
    read("cmake", ["--version"]);
    return "cmake";
  } catch {
    const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || (windows ? join(process.env.LOCALAPPDATA ?? "", "Android", "Sdk") : join(homedir(), "Android", "Sdk"));
    const versions = existsSync(join(sdk, "cmake")) ? readdirSync(join(sdk, "cmake")).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })) : [];
    const found = versions.map((version) => join(sdk, "cmake", version, "bin", `cmake${windows ? ".exe" : ""}`)).find(existsSync);
    if (!found) throw new Error("CMake was not found. Install it, or CMake from Android Studio's SDK Manager.");
    return found;
  }
}

/** ncnn with the graphics card and these layers alone, for the PC or the phone. Returns the folder it is in. */
function buildNcnn() {
  const name = android ? "android" : "desktop";
  const folder = join(work, `ncnn-${name}`);
  const tool = cmake();
  const off = ["OPENMP", "BUILD_TOOLS", "BUILD_EXAMPLES", "BUILD_BENCHMARK", "BUILD_TESTS", "C_API", "PIXEL", "PIXEL_ROTATE", "PIXEL_AFFINE", "PIXEL_DRAWING", "INT8", "WEIGHT_QUANT", "BF16", "RUNTIME_CPU"];
  // ncnn takes every extension of the processor that the compiler knows, and without RUNTIME_CPU it uses them all without
  // asking the processor. Few phones have SVE: on the others the first call ended the app. The card does the work, so nothing is lost.
  off.push("ARM82", "AVX");
  const every = [...readFileSync(join(source, "src", "CMakeLists.txt"), "utf8").matchAll(/^ncnn_add_layer\((\w+)/gm)].map((match) => match[1]);
  const unknown = [...LAYERS].filter((layer) => !every.includes(layer));
  if (unknown.length > 0) throw new Error(`ncnn has no layer ${unknown.join(", ")}`);
  const options = [
    "-DCMAKE_BUILD_TYPE=Release",
    `-DCMAKE_INSTALL_PREFIX=${join(folder, "out")}`,
    "-DNCNN_VULKAN=ON",
    ...off.map((option) => `-DNCNN_${option}=OFF`),
    ...every.filter((layer) => !LAYERS.has(layer)).map((layer) => `-DWITH_LAYER_${layer.toLowerCase()}=OFF`),
  ];
  if (android) {
    const ndk = join(dirname(androidLinker()), "..", "..", "..", "..", "..");
    const ninja = join(dirname(tool), `ninja${windows ? ".exe" : ""}`);
    options.push(
      "-GNinja",
      ...(tool !== "cmake" && existsSync(ninja) ? [`-DCMAKE_MAKE_PROGRAM=${ninja}`] : []),
      `-DCMAKE_TOOLCHAIN_FILE=${join(ndk, "build", "cmake", "android.toolchain.cmake")}`,
      "-DANDROID_ABI=arm64-v8a",
      // ncnn leaves shared pictures out of a build for an Android from before them.
      "-DANDROID_PLATFORM=android-29",
      "-DANDROID_STL=c++_static",
    );
  } else {
    // The C++ runtime goes into the program, so a PC needs nothing installed for it.
    options.push("-A", "x64", "-DNCNN_BUILD_WITH_STATIC_CRT=ON");
  }
  const inputs = createHash("sha256").update(JSON.stringify([NCNN_COMMIT, options, ...(android ? [PRIORITY, WAITS] : [])])).digest("hex");
  const stamp = join(folder, "inputs.sha256");
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === inputs) return join(folder, "out");
  fetchNcnn();
  run("git", ["submodule", "update", "-q", "--init", "--depth", "1", "glslang"], { cwd: source });
  // CMake remembers every option of the build before, also those that this one no longer has.
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const quiet = { stdio: ["ignore", "ignore", "inherit"] };
  run(tool, ["-S", source, "-B", folder, ...options], quiet);
  run(tool, ["--build", folder, "--config", "Release", "--target", "install", "--parallel"], quiet);
  writeFileSync(stamp, inputs);
  return join(folder, "out");
}

/** The sources are read for their list of layers before the build, so they have to be there. */
function fetchNcnn() {
  fetchPinned(source, NCNN, NCNN_COMMIT);
  lowerPriority(join(source, "src", "gpu.cpp"));
  withoutWaits(join(source, "src", "net.cpp"));
}

const environment = (ncnn) => ({
  CARGO_TARGET_DIR: join(work, "target"),
  NEURAL_NCNN: ncnn,
  NEURAL_MODEL: model,
  // As ncnn is built. On a phone the runtime goes in another way (build.rs).
  ...(windows && !android ? { RUSTFLAGS: "-C target-feature=+crt-static" } : {}),
});

function buildDesktop() {
  if (!windows) throw new Error("The PC's program is for Windows.");
  const ncnn = buildNcnn();
  run("cargo", ["build", "--release", "--locked", "--manifest-path", join(here, "Cargo.toml"), "--bin", "grabberx-neural", "--features", "ncnn"], {
    env: { ...process.env, ...environment(ncnn) },
  });
  const bin = join(work, "bin");
  mkdirSync(bin, { recursive: true });
  const made = [
    [join(work, "target", "release", "grabberx-neural.exe"), "grabberx-neural.exe"],
    [join(here, "LICENSE.rife.txt"), "LICENSE.rife.txt"],
    [join(source, "LICENSE.txt"), "LICENSE.ncnn.txt"],
    [join(source, "glslang", "LICENSE.txt"), "LICENSE.glslang.txt"],
  ].map(([from, name]) => {
    copyFileSync(from, join(bin, name));
    return join(bin, name);
  });
  console.log(`RIFE built into ${bin}`);
  return made;
}

function buildAndroid() {
  const ncnn = buildNcnn();
  run("rustup", ["target", "add", ANDROID_TARGET], { cwd: here });
  const linker = androidLinker();
  run("cargo", ["build", "--release", "--locked", "--target", ANDROID_TARGET, "--manifest-path", join(here, "Cargo.toml"), "--lib", "--features", "ncnn"], {
    env: {
      ...androidEnv(),
      ...environment(ncnn),
      CXX_aarch64_linux_android: linker.replace(/clang(\.cmd)?$/, "clang++$1"),
      AR_aarch64_linux_android: join(dirname(linker), `llvm-ar${windows ? ".exe" : ""}`),
    },
  });
  const made = installJniLibs([join(work, "target", ANDROID_TARGET, "release", "libgrabberx_neural.so")]);
  console.log(`The phone's RIFE library built into ${dirname(made[0])}`);
  return made;
}

async function build() {
  await fetchModel();
  fetchNcnn();
  if (prepareOnly) {
    console.log(JSON.stringify(environment(buildNcnn())));
    return;
  }
  const inputs = inputsOf(here, [NCNN_COMMIT, android ? androidLinker() : process.platform]);
  buildOnce(join(work, `${android ? "android" : "desktop"}.stamp.json`), inputs, android ? buildAndroid : buildDesktop);
}

await build();

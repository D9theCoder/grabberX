// What the builds of open-svpflow (scripts/svpflow) and LSFG (scripts/lsfg) share.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const windows = process.platform === "win32";

export const run = (command, args, options = {}) => execFileSync(command, args, { stdio: "inherit", ...options });
export const read = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();

/** Leaves the repository in `source` checked out at `commit`. */
export function fetchPinned(source, repository, commit) {
  if (!existsSync(join(source, ".git"))) {
    mkdirSync(source, { recursive: true });
    run("git", ["init", "-q"], { cwd: source });
    run("git", ["remote", "add", "origin", repository], { cwd: source });
  }
  const head = () => {
    try {
      return read("git", ["rev-parse", "HEAD"], source);
    } catch {
      return "";
    }
  };
  if (head() !== commit) {
    run("git", ["fetch", "-q", "--depth", "1", "origin", commit], { cwd: source });
    run("git", ["checkout", "-q", "--force", "FETCH_HEAD"], { cwd: source });
  }
  if (head() !== commit) throw new Error(`${source} is not at the pinned commit`);
}

export function androidLinker() {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || (windows ? join(process.env.LOCALAPPDATA ?? "", "Android", "Sdk") : join(homedir(), "Android", "Sdk"));
  const ndks = process.env.ANDROID_NDK_HOME ? [process.env.ANDROID_NDK_HOME] : readdirSync(join(sdk, "ndk")).sort().reverse().map((version) => join(sdk, "ndk", version));
  const host = windows ? "windows-x86_64" : process.platform === "darwin" ? "darwin-x86_64" : "linux-x86_64";
  for (const ndk of ndks) {
    const linker = join(ndk, "toolchains", "llvm", "prebuilt", host, "bin", `aarch64-linux-android29-clang${windows ? ".cmd" : ""}`);
    if (existsSync(linker)) return linker;
  }
  throw new Error("The Android NDK was not found. Set ANDROID_NDK_HOME.");
}

export const ANDROID_TARGET = "aarch64-linux-android";

export function androidEnv() {
  return {
    ...process.env,
    CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER: androidLinker(),
    // Android 15 phones may use 16 KB memory pages.
    CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS: "-C link-arg=-Wl,-z,max-page-size=16384",
  };
}

/** What cargo writes; everything else in a script's folder goes into its build. */
const BUILT = new Set(["target", "node_modules", ".git"]);

function filesUnder(folder) {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => !BUILT.has(entry.name))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((entry) => (entry.isDirectory() ? filesUnder(join(folder, entry.name)) : [join(folder, entry.name)]));
}

/** One hash of everything a build is made from: its folder, what both scripts share, the compiler and `more`. */
export function inputsOf(folder, more = []) {
  const hash = createHash("sha256").update(JSON.stringify(more)).update(read("rustc", ["-vV"], folder));
  for (const file of [...filesUnder(folder), fileURLToPath(import.meta.url)]) {
    // Git may check a file out with either line ending.
    hash.update(`\0${relative(root, file).replaceAll("\\", "/")}\0`).update(readFileSync(file, "latin1").replaceAll("\r\n", "\n"));
  }
  return hash.digest("hex");
}

const hashOf = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

/**
 * Runs `build`, unless the last run had the same `inputs` and what it made is still there unchanged. `build` returns
 * the files it made. Asking git, rustup and cargo whether there is anything to do takes seconds each time.
 */
export function buildOnce(stamp, inputs, build) {
  try {
    const last = JSON.parse(readFileSync(stamp, "utf8"));
    if (last.inputs === inputs && Object.entries(last.files).every(([file, hash]) => hashOf(join(root, file)) === hash)) {
      console.log(`Unchanged: ${relative(root, stamp)}`);
      return;
    }
  } catch {
    // Never built, or something it made is gone.
  }
  rmSync(stamp, { force: true });
  const files = build();
  mkdirSync(dirname(stamp), { recursive: true });
  writeFileSync(stamp, JSON.stringify({ inputs, files: Object.fromEntries(files.map((file) => [relative(root, file), hashOf(file)])) }));
}

/** Copies built libraries into the phone's smooth-motion module and returns the copies. */
export function installJniLibs(files) {
  const jni = join(root, "apps", "mobile", "modules", "smooth-motion", "android", "src", "main", "jniLibs", "arm64-v8a");
  mkdirSync(jni, { recursive: true });
  return files.map((file) => {
    const copy = join(jni, basename(file));
    copyFileSync(file, copy);
    return copy;
  });
}

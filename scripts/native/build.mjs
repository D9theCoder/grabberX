// What the builds of open-svpflow (scripts/svpflow) and LSFG (scripts/lsfg) share.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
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

export const ANDROID_TARGET = "aarch64-linux-android";

export function androidEnv() {
  return {
    ...process.env,
    CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER: androidLinker(),
    // Android 15 phones may use 16 KB memory pages.
    CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS: "-C link-arg=-Wl,-z,max-page-size=16384",
  };
}

/** Copies built libraries into the phone's smooth-motion module and returns that folder. */
export function installJniLibs(files) {
  const jni = join(root, "apps", "mobile", "modules", "smooth-motion", "android", "src", "main", "jniLibs", "arm64-v8a");
  mkdirSync(jni, { recursive: true });
  for (const file of files) copyFileSync(file, join(jni, file.split(/[\\/]/).pop()));
  return jni;
}

import "server-only";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { AiStatus } from "@grabberx/shared/lib/smooth-cache";
import { devRoot } from "@/server/dev-root";
import { envSmooth, envSmoothAi, isPackaged } from "@/server/env";
import { detectGpuEncoder, killTree } from "@/server/offline/ffmpeg";
import { gatherHome } from "@/server/store";
import { findFfmpeg } from "@/server/video-poster";

/**
 * What RIFE and EMA-VFI need: Python, PyTorch with TensorRT, and the weights. It is several gigabytes, so it is not in
 * the installer; it is downloaded when asked for, every file checked against `manifest.json` or `requirements.lock`.
 */

interface Manifest {
  version: number;
  uv: { url: string; sha256: string };
  python: string;
  files: Array<{ path: string; url: string; size: number; sha256: string }>;
}

export const aiDir = () => envSmoothAi() ?? join(/*turbopackIgnore: true*/ gatherHome(), "ai");

/** The worker and its lists, shipped with the app. */
function scriptsDir(): string | null {
  const tools = envSmooth();
  const dir = isPackaged() ? (tools ? join(tools, "ai") : null) : join(/*turbopackIgnore: true*/ devRoot(), "scripts", "ai-interp");
  return dir !== null && existsSync(join(/*turbopackIgnore: true*/ dir, "worker.py")) ? dir : null;
}

function pythonExe(): string | null {
  const root = join(/*turbopackIgnore: true*/ aiDir(), "python");
  try {
    for (const name of readdirSync(/*turbopackIgnore: true*/ root)) {
      const full = join(/*turbopackIgnore: true*/ root, name);
      // uv also makes a link named after the minor version; the real folder is the one that survives a move.
      if (!lstatSync(full).isDirectory()) continue;
      const exe = join(full, "python.exe");
      if (existsSync(exe)) return exe;
    }
  } catch {
    return null;
  }
  return null;
}

/** Changes when the worker's packages or downloads do, so an app update sets the engine up again. */
function stamp(scripts: string): string {
  const hash = createHash("sha256");
  for (const name of ["manifest.json", "requirements.lock"]) hash.update(readFileSync(join(/*turbopackIgnore: true*/ scripts, name), "utf8").replaceAll("\r\n", "\n"));
  return hash.digest("hex");
}

function isReady(scripts: string): boolean {
  try {
    const ready = JSON.parse(readFileSync(join(/*turbopackIgnore: true*/ aiDir(), "ready.json"), "utf8")) as { stamp?: string };
    return ready.stamp === stamp(scripts) && pythonExe() !== null;
  } catch {
    return false;
  }
}

export function aiWorker(): { python: string; script: string; dir: string } {
  const scripts = scriptsDir();
  const python = pythonExe();
  if (!scripts || !python || !isReady(scripts)) throw new Error("The AI engine isn't set up. Set it up under Settings, Motion.");
  return { python, script: join(scripts, "worker.py"), dir: aiDir() };
}

export const aiEngineReady = () => {
  const scripts = scriptsDir();
  return scripts !== null && isReady(scripts);
};

interface Setup {
  installing: { abort: AbortController; note: string } | null;
  error: string | null;
  bytes: number;
  measuredAt: number;
  measuring: Promise<void> | null;
}

const SETUP_KEY = Symbol.for("gather.smooth.ai");

function setup(): Setup {
  const holder = globalThis as unknown as Record<symbol, Setup | undefined>;
  return (holder[SETUP_KEY] ??= { installing: null, error: null, bytes: 0, measuredAt: 0, measuring: null });
}

/** `seen`: uv links its cache into the installed packages, and a linked file takes its space once. */
async function sizeOf(path: string, seen = new Set<bigint>()): Promise<number> {
  const info = await lstat(path, { bigint: true }).catch(() => null);
  if (!info) return 0;
  if (info.isFile()) {
    if (info.nlink > 1) {
      if (seen.has(info.ino)) return 0;
      seen.add(info.ino);
    }
    return Number(info.size);
  }
  if (!info.isDirectory()) return 0;
  let total = 0;
  for (const name of await readdir(path).catch(() => [])) total += await sizeOf(join(path, name), seen);
  return total;
}

const MEASURE_EVERY_MS = 10_000;

/** Walking tens of thousands of files takes a moment, so the answer given is the last one measured. */
function measuredBytes(): number {
  void measure();
  return setup().bytes;
}

/** The engine's size on disk, waiting for a measure under way. */
export async function aiEngineBytes(): Promise<number> {
  await measure();
  return setup().bytes;
}

function measure(): Promise<void> {
  const state = setup();
  if (!state.measuring && Date.now() - state.measuredAt > MEASURE_EVERY_MS) {
    state.measuring = sizeOf(aiDir())
      .then((bytes) => {
        state.bytes = bytes;
        state.measuredAt = Date.now();
      })
      .finally(() => {
        state.measuring = null;
      });
  }
  return state.measuring ?? Promise.resolve();
}

export async function aiStatus(): Promise<AiStatus> {
  const state = setup();
  const scripts = scriptsDir();
  const base = { bytes: measuredBytes(), folder: aiDir() };
  if (process.platform !== "win32" || !scripts) return { ...base, state: "unavailable", note: "RIFE and EMA-VFI aren't part of this build." };
  if (state.installing) return { ...base, state: "installing", note: state.installing.note };
  if (isReady(scripts)) return { ...base, state: "ready", note: null };
  if (state.error) return { ...base, state: "failed", note: state.error };
  const ffmpeg = await findFfmpeg();
  if (!ffmpeg || (await detectGpuEncoder(ffmpeg)) !== "h264_nvenc") return { ...base, state: "unavailable", note: "RIFE and EMA-VFI need an NVIDIA graphics card." };
  return { ...base, state: "absent", note: null };
}

function command(exe: string, args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(/*turbopackIgnore: true*/ exe, args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env });
    let out = "";
    let log = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      out = (out + text).slice(-20_000);
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      log = (log + text).slice(-8000);
    });
    const abort = () => killTree(child);
    signal.addEventListener("abort", abort, { once: true });
    child.once("error", reject);
    child.once("close", (code) => {
      signal.removeEventListener("abort", abort);
      if (code === 0) resolve(out);
      else {
        console.error(`grabberX: ${basename(exe)} failed (${code}).\n${log}`);
        reject(new Error(log.trim().split(/\r?\n/).at(-1) ?? `${basename(exe)} failed.`));
      }
    });
  });
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

const system32 = (name: string) => join(process.env.SystemRoot ?? "C:\\Windows", "System32", name);

/** Windows' own curl, not `fetch`: Next's copy of it holds a whole response in memory, and a model is 250 MB. */
async function download(url: string, to: string, sha256: string, signal: AbortSignal): Promise<void> {
  if (existsSync(to) && (await sha256Of(to)) === sha256) return;
  await mkdir(dirname(to), { recursive: true });
  const part = `${to}.part`;
  // The last two give up on a connection that has stopped sending, which would otherwise be waited on for good.
  const args = ["--fail", "--location", "--silent", "--show-error", "--retry", "3", "--speed-limit", "1024", "--speed-time", "60"];
  await command(system32("curl.exe"), [...args, "--output", part, url], process.env, signal);
  if ((await sha256Of(part)) !== sha256) {
    await rm(part, { force: true });
    throw new Error(`The download of ${basename(to)} was damaged. Try again.`);
  }
  await rename(part, to);
}

async function install(scripts: string, signal: AbortSignal, step: (note: string) => void): Promise<void> {
  const dir = aiDir();
  const manifest = JSON.parse(await readFile(join(/*turbopackIgnore: true*/ scripts, "manifest.json"), "utf8")) as Manifest;
  await mkdir(dir, { recursive: true });
  await rm(join(dir, "ready.json"), { force: true });

  step("Downloading the installer tool");
  const uv = join(dir, "uv", "uv.exe");
  if (!existsSync(uv)) {
    const zip = join(dir, "uv.zip");
    await download(manifest.uv.url, zip, manifest.uv.sha256, signal);
    await mkdir(dirname(uv), { recursive: true });
    await command(system32("tar.exe"), ["-xf", zip, "-C", dirname(uv)], process.env, signal);
    await rm(zip, { force: true });
  }
  const env = {
    ...process.env,
    UV_CACHE_DIR: join(dir, "cache"),
    UV_PYTHON_INSTALL_DIR: join(dir, "python"),
    UV_PYTHON_PREFERENCE: "only-managed",
    UV_NO_CONFIG: "1",
  };

  step("Installing Python");
  await command(uv, ["python", "install", manifest.python, "--no-bin", "--no-registry"], env, signal);
  const python = pythonExe();
  if (!python) throw new Error("Python didn't install.");

  step("Downloading PyTorch and TensorRT, about 4 GB");
  await command(
    uv,
    ["pip", "sync", join(scripts, "requirements.lock"), "--python", python, "--require-hashes", "--break-system-packages", "--index-strategy", "unsafe-best-match"],
    env,
    signal,
  );

  step("Downloading the RIFE and EMA-VFI models");
  for (const file of manifest.files) await download(file.url, join(dir, ...file.path.split("/")), file.sha256, signal);

  step("Checking the graphics card");
  const answer = await command(python, ["-I", join(scripts, "worker.py"), "--check"], { ...process.env, PYTHONWARNINGS: "ignore" }, signal);
  const check = JSON.parse(answer.trim().split(/\r?\n/).at(-1)!) as { cuda: boolean };
  if (!check.cuda) throw new Error("PyTorch can't see an NVIDIA card. Update the graphics driver and try again.");
  await writeFile(join(dir, "ready.json"), JSON.stringify({ stamp: stamp(scripts), ...check }));
  await rm(join(dir, "cache"), { recursive: true, force: true }).catch(() => {});
}

export function installAiEngine(): void {
  const state = setup();
  const scripts = scriptsDir();
  if (state.installing || !scripts) return;
  const abort = new AbortController();
  const installing = { abort, note: "Starting" };
  state.installing = installing;
  state.error = null;
  void install(scripts, abort.signal, (note) => {
    installing.note = note;
  })
    .catch((error: unknown) => {
      if (abort.signal.aborted) return;
      console.error("grabberX: could not set up the AI engine.", error);
      state.error = error instanceof Error ? error.message : "The AI engine couldn't be set up.";
    })
    .finally(() => {
      state.installing = null;
      state.measuredAt = 0;
    });
}

export function stopAiInstall(): void {
  setup().installing?.abort.abort();
}

export async function removeAiEngine(): Promise<void> {
  const state = setup();
  stopAiInstall();
  state.error = null;
  // A process that was just killed still holds its files for a moment.
  await rm(aiDir(), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  state.bytes = 0;
  state.measuredAt = 0;
}

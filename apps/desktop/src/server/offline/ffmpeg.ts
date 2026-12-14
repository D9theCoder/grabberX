import "server-only";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { constants as osConstants, setPriority } from "node:os";
import type { OfflineEncoderStatus, OfflineQualitySpec } from "@grabberx/shared/lib/offline";
import { killTreeWindows } from "@/server/runner";
import { globalSingleton } from "@/server/singleton";
import { findFfmpeg } from "@/server/video-poster";

const PROBE_TIMEOUT_MS = 20_000;
const GPU_TEST_TIMEOUT_MS = 10_000;
const MAX_STDERR_BYTES = 32 * 1024;
/** How long a killed ffmpeg gets to let go of its output file before the answer stops waiting for it. */
const KILL_WAIT_MS = 5_000;

export type GpuCodec = "h264_nvenc" | "h264_qsv" | "h264_amf";
export type VideoCodec = "libx264" | GpuCodec;

const GPU_NAMES: Record<GpuCodec, string> = {
  h264_nvenc: "NVIDIA graphics card",
  h264_qsv: "Intel graphics",
  h264_amf: "AMD graphics card",
};

/** Windows' Chocolatey shim spawns the real ffmpeg, and a plain kill would leave that child encoding. */
export function killTree(child: ChildProcess): void {
  if (process.platform === "win32" && child.pid !== undefined) void killTreeWindows(child.pid);
  else child.kill();
}

export interface RunOptions {
  signal?: AbortSignal;
  timeoutMs: number;
  /** Seconds of the output written so far, from `-progress pipe:1`. */
  onProgress?: (seconds: number) => void;
  onStdout?: (chunk: Buffer) => void;
}

export interface RunResult {
  ok: boolean;
  code: number | null;
  aborted: boolean;
  timedOut: boolean;
  spawnFailed: boolean;
  /** The start of ffmpeg's log, which is where it prints what it found in the input. */
  stderr: string;
}

/** Runs ffmpeg at below-normal priority, out of the way of interactive PC work and downloads. */
export function runFfmpeg(exe: string, args: string[], options: RunOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    const result: RunResult = { ok: false, code: null, aborted: false, timedOut: false, spawnFailed: false, stderr: "" };
    const { signal, onProgress } = options;
    if (signal?.aborted) return resolve({ ...result, aborted: true });
    let child: ChildProcess;
    try {
      child = spawn(/*turbopackIgnore: true*/ exe, args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      return resolve({ ...result, spawnFailed: true });
    }
    const log: Buffer[] = [];
    let logged = 0;
    let killWait: ReturnType<typeof setTimeout> | undefined;
    const finish = (patch: Partial<RunResult> = {}) => {
      clearTimeout(timer);
      clearTimeout(killWait);
      signal?.removeEventListener("abort", onAbort);
      resolve({ ...result, stderr: Buffer.concat(log).toString("utf8"), ...patch });
    };
    // The answer waits for the process to be gone, so the caller can delete what it was writing.
    const stop = (why: "aborted" | "timedOut") => {
      result[why] = true;
      killTree(child);
      killWait ??= setTimeout(finish, KILL_WAIT_MS);
    };
    const onAbort = () => stop("aborted");
    const timer = setTimeout(() => stop("timedOut"), options.timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (child.pid !== undefined) {
      try {
        setPriority(child.pid, osConstants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        // The process may have exited already, or the system may refuse to lower it.
      }
    }

    child.stderr?.on("data", (chunk: Buffer) => {
      if (logged >= MAX_STDERR_BYTES) return;
      logged += chunk.length;
      log.push(chunk);
    });
    let pending = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      options.onStdout?.(chunk);
      if (!onProgress) return;
      const lines = (pending + chunk.toString("utf8")).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const match = /^out_time_us=(\d+)/.exec(line.trim());
        if (match) onProgress(Number(match[1]) / 1_000_000);
      }
    });
    child.on("error", () => finish({ spawnFailed: true }));
    child.on("close", (code) => finish({ ok: code === 0 && !result.aborted && !result.timedOut, code }));
  });
}

export interface VideoProbe {
  containers: string[];
  durationSec: number | null;
  videoCodec: string;
  pixFmt: string | null;
  /** As shown: a clip stored sideways with a rotation flag reports its turned size. */
  width: number;
  height: number;
  fps: number | null;
  videoKbps: number | null;
  audio: { codec: string; kbps: number | null; channels: number } | null;
}

function channelCount(text: string): number {
  if (/\bmono\b/.test(text)) return 1;
  if (/\bstereo\b/.test(text)) return 2;
  const match = /\b(\d)\.(\d)\b/.exec(text);
  if (match) return Number(match[1]) + Number(match[2]);
  const channels = /\b(\d+) channels\b/.exec(text);
  return channels ? Number(channels[1]) : 2;
}

const streamKbps = (line: string): number | null => {
  const found = /,\s*(\d+)\s*kb\/s/.exec(line)?.[1];
  return found ? Number(found) : null;
};

/** Reads what `ffmpeg -i <file>` prints about a file. Returns null when it has no video stream. */
export function parseVideoProbe(log: string): VideoProbe | null {
  const lines = log.split(/\r?\n/);
  const inputLine = lines.find((line) => line.startsWith("Input #0"));
  const containers = /^Input #0, (.+?), from /.exec(inputLine ?? "")?.[1]?.split(",").map((part) => part.trim()) ?? [];
  const duration = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(log);
  const containerKbps = /Duration:[^\n]*?bitrate:\s*(\d+)\s*kb\/s/.exec(log)?.[1];

  const streamAt = lines.findIndex((line) => /Stream #0:\d+.*Video:/.test(line) && !line.includes("attached pic"));
  if (streamAt < 0) return null;
  const videoLine = lines[streamAt]!;
  const codec = /Video:\s*([\w-]+)/.exec(videoLine)?.[1];
  const size = /,\s*(\d{2,5})x(\d{2,5})(?=[\s,[])/.exec(videoLine);
  if (!codec || !size) return null;
  let width = Number(size[1]);
  let height = Number(size[2]);
  const nextStream = lines.findIndex((line, index) => index > streamAt && /^\s*Stream #/.test(line));
  const block = lines.slice(streamAt, nextStream < 0 ? undefined : nextStream).join("\n");
  const rotation = /rotation of (-?\d+(?:\.\d+)?) degrees/.exec(block)?.[1];
  if (rotation !== undefined && Math.abs(Number(rotation)) % 180 === 90) [width, height] = [height, width];
  const fps = /(\d+(?:\.\d+)?)\s*fps/.exec(videoLine)?.[1] ?? /(\d+(?:\.\d+)?)\s*tbr/.exec(videoLine)?.[1];

  const audioLine = lines.find((line) => /Stream #0:\d+.*Audio:/.test(line));
  const audioKbps = audioLine ? streamKbps(audioLine) : null;
  return {
    containers,
    durationSec: duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : null,
    videoCodec: codec,
    pixFmt: /\b(yuvj?4[0-4]{2}p\d*(?:le|be)?|nv12|gray\w*|rgb\w*|bgr\w*|gbrp\w*|pal8)\b/.exec(videoLine)?.[1] ?? null,
    width,
    height,
    fps: fps ? Number(fps) : null,
    videoKbps: streamKbps(videoLine) ?? (containerKbps ? Math.max(0, Number(containerKbps) - (audioKbps ?? 0)) : null),
    audio: audioLine ? { codec: /Audio:\s*([\w-]+)/.exec(audioLine)?.[1] ?? "unknown", kbps: audioKbps, channels: channelCount(audioLine) } : null,
  };
}

export async function probeVideo(exe: string, path: string, signal?: AbortSignal): Promise<VideoProbe | null> {
  const run = await runFfmpeg(exe, ["-hide_banner", "-nostdin", "-i", path], { timeoutMs: PROBE_TIMEOUT_MS, ...(signal ? { signal } : {}) });
  // ffmpeg exits with 1 here because no output was asked for; the log is all that matters.
  if (run.spawnFailed || run.timedOut || run.aborted) return null;
  return parseVideoProbe(run.stderr);
}

async function verifyGpuCodec(exe: string, codec: GpuCodec): Promise<boolean> {
  const args = [
    ...["-hide_banner", "-loglevel", "error", "-nostdin", "-f", "lavfi", "-i", "color=c=black:s=256x256:d=0.1"],
    ...["-frames:v", "1", "-pix_fmt", codec === "h264_qsv" ? "nv12" : "yuv420p", "-c:v", codec, "-f", "null", "-"],
  ];
  return (await runFfmpeg(exe, args, { timeoutMs: GPU_TEST_TIMEOUT_MS })).ok;
}

/** The first hardware H.264 encoder that really encodes on this PC, or null. Looked up once per ffmpeg. */
export function detectGpuEncoder(exe: string): Promise<GpuCodec | null> {
  const found = globalSingleton("offline.gpu", () => new Map<string, Promise<GpuCodec | null>>());
  let codec = found.get(exe);
  if (!codec) {
    // A real test encode, not the encoder list: a listed encoder with no matching card or driver fails here.
    codec = (async () => {
      for (const candidate of Object.keys(GPU_NAMES) as GpuCodec[]) {
        if (await verifyGpuCodec(exe, candidate)) return candidate;
      }
      return null;
    })();
    found.set(exe, codec);
  }
  return codec;
}

export async function getOfflineEncoderStatus(): Promise<OfflineEncoderStatus> {
  const exe = await findFfmpeg();
  if (!exe) return { ffmpegAvailable: false, label: "ffmpeg is missing, so videos can't be saved offline." };
  const gpu = await detectGpuEncoder(exe);
  return {
    ffmpegAvailable: true,
    label: gpu ? `ffmpeg ready. Your ${GPU_NAMES[gpu]} speeds up long videos.` : "ffmpeg ready.",
  };
}

export interface TranscodeOptions {
  source: string;
  output: string;
  probe: VideoProbe;
  spec: OfflineQualitySpec;
  codec: VideoCodec;
  threads: number;
}

const COPYABLE_AUDIO_KBPS = 192;

/** One video and at most one audio stream, without subtitles or data. */
const inputArgs = (source: string) => ["-i", source, "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn"];
const mp4Args = (output: string) => ["-movflags", "+faststart", "-f", "mp4", output];
const QUIET = ["-hide_banner", "-loglevel", "error", "-nostats", "-nostdin"];

function videoArgs({ spec, codec, threads }: TranscodeOptions): string[] {
  const maxrate = ["-maxrate", `${spec.maxKbps}k`];
  const bufsize = ["-bufsize", `${spec.maxKbps * 2}k`];
  const high = ["-profile:v", "high", "-pix_fmt", "yuv420p"];
  const crf = String(spec.crf);
  switch (codec) {
    case "libx264":
      return ["-c:v", codec, "-preset", "medium", "-crf", crf, ...maxrate, ...bufsize, ...high, "-threads", String(threads)];
    case "h264_nvenc":
      return ["-c:v", codec, "-preset", "p6", "-tune", "hq", "-rc", "vbr", "-cq", crf, "-b:v", "0", ...maxrate, ...bufsize, "-spatial-aq", "1", ...high];
    case "h264_qsv":
      return ["-c:v", codec, "-global_quality", crf, "-preset", "slow", "-profile:v", "high", "-pix_fmt", "nv12"];
    case "h264_amf":
      return ["-c:v", codec, "-quality", "quality", "-rc", "vbr_peak", "-b:v", `${Math.round(spec.maxKbps / 2)}k`, ...maxrate, ...high];
  }
}

export function buildTranscodeArgs(options: TranscodeOptions): string[] {
  const { source, output, probe, spec } = options;
  const filters: string[] = [];
  if (Math.min(probe.width, probe.height) > spec.videoShortEdge) {
    const size = probe.width <= probe.height ? `${spec.videoShortEdge}:-2` : `-2:${spec.videoShortEdge}`;
    filters.push(`scale=${size}:flags=lanczos`);
  }
  if (probe.fps !== null && probe.fps > 60.5) filters.push("fps=60");

  const { audio } = probe;
  const copyAudio = audio?.codec === "aac" && audio.channels <= 2 && (audio.kbps === null || audio.kbps <= COPYABLE_AUDIO_KBPS);
  const audioArgs = !audio ? ["-an"] : copyAudio ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", `${spec.audioKbps}k`, "-ac", "2"];

  return [
    ...QUIET,
    ...["-progress", "pipe:1", "-y"],
    ...inputArgs(source),
    ...["-map_metadata", "-1"],
    ...(filters.length > 0 ? ["-vf", filters.join(",")] : []),
    ...videoArgs(options),
    ...audioArgs,
    ...mp4Args(output),
  ];
}

/** Rewrites a compatible video into a plain MP4 without touching its pictures, so nothing is lost. */
export function buildRemuxArgs(source: string, output: string): string[] {
  return [...QUIET, "-y", ...inputArgs(source), "-c", "copy", ...mp4Args(output)];
}

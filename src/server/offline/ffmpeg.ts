import "server-only";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { constants as osConstants, setPriority } from "node:os";
import type { OfflineEncoderStatus, OfflineQualitySpec } from "@/lib/offline";
import { findFfmpeg } from "@/server/video-poster";

const PROBE_TIMEOUT_MS = 20_000;
const GPU_TEST_TIMEOUT_MS = 10_000;
const MAX_STDERR_BYTES = 32 * 1024;

export type GpuCodec = "h264_nvenc" | "h264_qsv" | "h264_amf";
export type VideoCodec = "libx264" | GpuCodec;

const GPU_CANDIDATES: readonly GpuCodec[] = ["h264_nvenc", "h264_qsv", "h264_amf"];
const GPU_NAMES: Record<GpuCodec, string> = {
  h264_nvenc: "NVIDIA graphics card",
  h264_qsv: "Intel graphics",
  h264_amf: "AMD graphics card",
};

/** Windows' Chocolatey shim spawns the real ffmpeg, and a plain kill would leave that child encoding. */
export function killTree(child: ChildProcess): void {
  if (process.platform !== "win32" || child.pid === undefined) {
    child.kill();
    return;
  }
  const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
    shell: false,
    windowsHide: true,
    stdio: "ignore",
  });
  killer.on("error", () => child.kill());
}

export interface RunOptions {
  signal?: AbortSignal;
  timeoutMs: number;
  /** Seconds of the output written so far, from `-progress pipe:1`. */
  onProgress?: (seconds: number) => void;
  onChild?: (child: ChildProcess | null) => void;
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

export function runFfmpeg(exe: string, args: string[], options: RunOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    const result: RunResult = { ok: false, code: null, aborted: false, timedOut: false, spawnFailed: false, stderr: "" };
    if (options.signal?.aborted) {
      resolve({ ...result, aborted: true });
      return;
    }
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let child: ChildProcess | null = null;
    const finish = (patch: Partial<RunResult>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      options.onChild?.(null);
      resolve({ ...result, ...patch });
    };
    const onAbort = () => {
      if (child) killTree(child);
      finish({ aborted: true });
    };

    try {
      child = spawn(/*turbopackIgnore: true*/ exe, args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      finish({ spawnFailed: true });
      return;
    }
    options.onChild?.(child);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (child.pid !== undefined) {
      try {
        setPriority(child.pid, osConstants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        // The process may have exited already, or the system may refuse to lower it.
      }
    }
    timer = setTimeout(() => {
      if (child) killTree(child);
      finish({ timedOut: true });
    }, options.timeoutMs);

    const log: Buffer[] = [];
    let logged = 0;
    child.stderr?.on("data", (chunk: Buffer) => {
      if (logged >= MAX_STDERR_BYTES) return;
      logged += chunk.length;
      log.push(chunk);
    });
    let pending = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      if (!options.onProgress) return;
      pending += chunk.toString("utf8");
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const match = /^out_time_us=(\d+)/.exec(line.trim());
        if (match) options.onProgress(Number(match[1]) / 1_000_000);
      }
    });
    child.on("error", () => finish({ spawnFailed: true }));
    child.on("close", (code) => {
      finish({ ok: code === 0, code, stderr: Buffer.concat(log).toString("utf8") });
    });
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

/** Reads what `ffmpeg -i <file>` prints about a file. Returns null when it has no video stream. */
export function parseVideoProbe(log: string): VideoProbe | null {
  const lines = log.split(/\r?\n/);
  const inputLine = lines.find((line) => line.startsWith("Input #0"));
  const containers = inputLine ? (/^Input #0, (.+?), from /.exec(inputLine)?.[1]?.split(",").map((part) => part.trim()) ?? []) : [];
  const durationMatch = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(log);
  const durationSec = durationMatch ? Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3]) : null;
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
  if (rotation !== undefined) {
    const turn = Math.abs(Number(rotation)) % 180;
    if (turn === 90) [width, height] = [height, width];
  }
  const pixFmt = /\b(yuvj?4[0-4]{2}p\d*(?:le|be)?|nv12|gray\w*|rgb\w*|bgr\w*|gbrp\w*|pal8)\b/.exec(videoLine)?.[1] ?? null;
  const fps = /(\d+(?:\.\d+)?)\s*fps/.exec(videoLine)?.[1] ?? /(\d+(?:\.\d+)?)\s*tbr/.exec(videoLine)?.[1];

  const audioLine = lines.find((line) => /Stream #0:\d+.*Audio:/.test(line));
  const audioKbps = audioLine ? /,\s*(\d+)\s*kb\/s/.exec(audioLine)?.[1] : undefined;
  let videoKbps: number | null = /,\s*(\d+)\s*kb\/s/.exec(videoLine)?.[1] ? Number(/,\s*(\d+)\s*kb\/s/.exec(videoLine)![1]) : null;
  if (videoKbps === null && containerKbps) {
    videoKbps = Math.max(0, Number(containerKbps) - (audioKbps ? Number(audioKbps) : 0));
  }

  return {
    containers,
    durationSec,
    videoCodec: codec,
    pixFmt,
    width,
    height,
    fps: fps ? Number(fps) : null,
    videoKbps,
    audio: audioLine
      ? { codec: /Audio:\s*([\w-]+)/.exec(audioLine)?.[1] ?? "unknown", kbps: audioKbps ? Number(audioKbps) : null, channels: channelCount(audioLine) }
      : null,
  };
}

export async function probeVideo(exe: string, path: string, signal?: AbortSignal): Promise<VideoProbe | null> {
  const run = await runFfmpeg(exe, ["-hide_banner", "-nostdin", "-i", path], { timeoutMs: PROBE_TIMEOUT_MS, ...(signal ? { signal } : {}) });
  // ffmpeg exits with 1 here because no output was asked for; the log is all that matters.
  if (run.spawnFailed || run.timedOut || run.aborted) return null;
  return parseVideoProbe(run.stderr);
}

interface GpuCache {
  byExe: Map<string, Promise<GpuCodec | null>>;
}

const GPU_CACHE_KEY = Symbol.for("gather.offline.gpu");

function gpuCache(): GpuCache {
  const holder = globalThis as unknown as Record<symbol, GpuCache | undefined>;
  return (holder[GPU_CACHE_KEY] ??= { byExe: new Map() });
}

async function verifyGpuCodec(exe: string, codec: GpuCodec): Promise<boolean> {
  const run = await runFfmpeg(
    exe,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-nostdin",
      "-f",
      "lavfi",
      "-i",
      "color=c=black:s=256x256:d=0.1",
      "-frames:v",
      "1",
      "-pix_fmt",
      codec === "h264_qsv" ? "nv12" : "yuv420p",
      "-c:v",
      codec,
      "-f",
      "null",
      "-",
    ],
    { timeoutMs: GPU_TEST_TIMEOUT_MS },
  );
  return run.ok;
}

/** The first hardware H.264 encoder that really encodes on this PC, or null. Looked up once per ffmpeg. */
export function detectGpuEncoder(exe: string): Promise<GpuCodec | null> {
  const cache = gpuCache();
  let found = cache.byExe.get(exe);
  if (!found) {
    // A real test encode, not the encoder list: a listed encoder with no matching card or driver fails here.
    found = (async () => {
      for (const codec of GPU_CANDIDATES) {
        if (await verifyGpuCodec(exe, codec)) return codec;
      }
      return null;
    })();
    cache.byExe.set(exe, found);
  }
  return found;
}

export function resetFfmpegStatusCache(): void {
  gpuCache().byExe.clear();
}

export function gpuName(codec: GpuCodec): string {
  return GPU_NAMES[codec];
}

export async function getOfflineEncoderStatus(): Promise<OfflineEncoderStatus> {
  const exe = await findFfmpeg();
  if (!exe) return { ffmpegAvailable: false, label: "ffmpeg is missing, so videos can't be saved offline." };
  const gpu = await detectGpuEncoder(exe);
  return {
    ffmpegAvailable: true,
    label: gpu ? `ffmpeg ready. Your ${gpuName(gpu)} speeds up long videos.` : "ffmpeg ready.",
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

export function buildTranscodeArgs({ source, output, probe, spec, codec, threads }: TranscodeOptions): string[] {
  const filters: string[] = [];
  const shortEdge = Math.min(probe.width, probe.height);
  if (shortEdge > spec.videoShortEdge) {
    filters.push(
      probe.width <= probe.height
        ? `scale=${spec.videoShortEdge}:-2:flags=lanczos`
        : `scale=-2:${spec.videoShortEdge}:flags=lanczos`,
    );
  }
  if (probe.fps !== null && probe.fps > 60.5) filters.push("fps=60");

  const maxrate = `${spec.maxKbps}k`;
  const bufsize = `${spec.maxKbps * 2}k`;
  const video: string[] =
    codec === "libx264"
      ? ["-c:v", "libx264", "-preset", "medium", "-crf", String(spec.crf), "-maxrate", maxrate, "-bufsize", bufsize, "-profile:v", "high", "-pix_fmt", "yuv420p", "-threads", String(threads)]
      : codec === "h264_nvenc"
        ? ["-c:v", "h264_nvenc", "-preset", "p6", "-tune", "hq", "-rc", "vbr", "-cq", String(spec.crf), "-b:v", "0", "-maxrate", maxrate, "-bufsize", bufsize, "-spatial-aq", "1", "-profile:v", "high", "-pix_fmt", "yuv420p"]
        : codec === "h264_qsv"
          ? ["-c:v", "h264_qsv", "-global_quality", String(spec.crf), "-preset", "slow", "-profile:v", "high", "-pix_fmt", "nv12"]
          : ["-c:v", "h264_amf", "-quality", "quality", "-rc", "vbr_peak", "-b:v", `${Math.round(spec.maxKbps / 2)}k`, "-maxrate", maxrate, "-profile:v", "high", "-pix_fmt", "yuv420p"];

  const audio = probe.audio
    ? probe.audio.codec === "aac" && probe.audio.channels <= 2 && (probe.audio.kbps === null || probe.audio.kbps <= COPYABLE_AUDIO_KBPS)
      ? ["-c:a", "copy"]
      : ["-c:a", "aac", "-b:a", `${spec.audioKbps}k`, "-ac", "2"]
    : ["-an"];

  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostats",
    "-nostdin",
    "-progress",
    "pipe:1",
    "-y",
    "-i",
    source,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-sn",
    "-dn",
    "-map_metadata",
    "-1",
    ...(filters.length > 0 ? ["-vf", filters.join(",")] : []),
    ...video,
    ...audio,
    "-movflags",
    "+faststart",
    "-f",
    "mp4",
    output,
  ];
}

/** Rewrites a compatible video into a plain MP4 without touching its pictures, so nothing is lost. */
export function buildRemuxArgs(source: string, output: string): string[] {
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostats",
    "-nostdin",
    "-y",
    "-i",
    source,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-sn",
    "-dn",
    "-c",
    "copy",
    "-movflags",
    "+faststart",
    "-f",
    "mp4",
    output,
  ];
}

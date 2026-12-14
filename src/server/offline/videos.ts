import "server-only";
import type { ChildProcess } from "node:child_process";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import { OFFLINE_SIZE_TOLERANCE } from "@grabberx/shared/lib/offline";
import type { OfflineQualitySpec } from "@grabberx/shared/lib/offline";
import { KEEP_RATIO } from "@/server/offline/images";
import { buildRemuxArgs, buildTranscodeArgs, probeVideo, runFfmpeg } from "@/server/offline/ffmpeg";
import type { GpuCodec, VideoCodec, VideoProbe } from "@/server/offline/ffmpeg";

const MIN_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_TIMEOUT_MS = 3 * 60 * 60 * 1000;
const UNKNOWN_DURATION_TIMEOUT_MS = 30 * 60 * 1000;
/** A hardware encoder is quicker but less efficient, so it only takes clips long enough for the wait to matter. */
const GPU_MIN_SECONDS = 240;
const MAX_FPS = 60.5;

export type VideoDecision =
  | { action: "pass" }
  | { action: "remux" }
  | { action: "transcode"; reason: "heavy" | "large" | "incompatible" };

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/**
 * Most downloaded videos are already small H.264, and re-encoding those makes them bigger and softer, so they are
 * served as they are. Only a video that is too large in pixels, too heavy for its size, or in a format a phone
 * browser may not play is re-encoded.
 */
export function decideVideo(probe: VideoProbe, fileName: string, spec: OfflineQualitySpec): VideoDecision {
  const playableVideo = probe.videoCodec === "h264" && (probe.pixFmt === "yuv420p" || probe.pixFmt === "yuvj420p");
  const playableAudio = probe.audio === null || probe.audio.codec === "aac" || probe.audio.codec === "mp3";
  const shortEdge = Math.min(probe.width, probe.height);
  const fits = shortEdge <= spec.videoShortEdge + OFFLINE_SIZE_TOLERANCE;
  const smooth = probe.fps === null || probe.fps <= MAX_FPS;
  if (!playableVideo || !playableAudio) return { action: "transcode", reason: "incompatible" };
  if (!fits) return { action: "transcode", reason: "large" };
  const limit = shortEdge > 720 ? spec.efficientKbpsHd : spec.efficientKbpsSd;
  const efficient = probe.videoKbps === null || probe.videoKbps <= limit;
  if (!efficient || !smooth) return { action: "transcode", reason: "heavy" };
  const ext = extensionOf(fileName);
  return ext === "mp4" || ext === "m4v" ? { action: "pass" } : { action: "remux" };
}

export function chooseCodec(probe: VideoProbe, gpu: GpuCodec | null, allVideos = false): VideoCodec {
  return gpu !== null && (allVideos || (probe.durationSec ?? 0) > GPU_MIN_SECONDS) ? gpu : "libx264";
}

export function transcodeTimeoutMs(probe: VideoProbe): number {
  if (probe.durationSec === null || probe.durationSec <= 0) return UNKNOWN_DURATION_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(probe.durationSec * 10_000)));
}

export type VideoResult =
  | { kind: "pass" }
  | { kind: "file"; size: number }
  | { kind: "aborted" }
  | { kind: "timeout" }
  | { kind: "failed"; reason: string };

export interface PrepareVideoOptions {
  exe: string;
  sourcePath: string;
  sourceSize: number;
  fileName: string;
  /** Where the finished MP4 goes; written through a temporary name first. */
  outputPath: string;
  spec: OfflineQualitySpec;
  gpu: GpuCodec | null;
  gpuAllVideos?: boolean;
  threads: number;
  signal: AbortSignal;
  onChild?: (child: ChildProcess | null) => void;
  /** 0 to 1 while an encode runs. */
  onProgress?: (fraction: number) => void;
}

/** True when the `moov` box comes before `mdat` (or the layout can't be told, so the file is left as it is). */
export async function isFastStartMp4(filePath: string): Promise<boolean> {
  let handle: FileHandle | null = null;
  try {
    handle = await open(filePath, "r");
    const { size: fileSize } = await handle.stat();
    const header = Buffer.alloc(16);
    let offset = 0;
    for (let boxes = 0; boxes < 64 && offset + 8 <= fileSize; boxes++) {
      const { bytesRead } = await handle.read(header, 0, 16, offset);
      if (bytesRead < 8) break;
      let boxSize = header.readUInt32BE(0);
      const type = header.toString("latin1", 4, 8);
      if (type === "moov") return true;
      if (type === "mdat") return false;
      if (boxSize === 1) {
        if (bytesRead < 16) break;
        boxSize = Number(header.readBigUInt64BE(8));
        if (!Number.isSafeInteger(boxSize) || boxSize < 16) break;
      } else if (boxSize === 0) {
        break;
      } else if (boxSize < 8) {
        break;
      }
      offset += boxSize;
    }
    return true;
  } catch {
    return true;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function sizeOf(path: string): Promise<number | null> {
  const info = await stat(path).catch(() => null);
  return info?.isFile() && info.size > 0 ? info.size : null;
}

export async function prepareVideo(options: PrepareVideoOptions): Promise<VideoResult> {
  const { exe, sourcePath, outputPath, spec, signal } = options;
  const probe = await probeVideo(exe, sourcePath, signal);
  if (signal.aborted) return { kind: "aborted" };
  if (!probe) return { kind: "failed", reason: "ffmpeg could not read the video" };

  let decision: VideoDecision = decideVideo(probe, options.fileName, spec);
  if (decision.action === "pass") {
    const ext = extensionOf(options.fileName);
    // A video whose index sits after the data can't start playing over the network until it is all fetched.
    if ((ext === "mp4" || ext === "m4v") && !(await isFastStartMp4(sourcePath))) {
      if (signal.aborted) return { kind: "aborted" };
      decision = { action: "remux" };
    } else {
      return { kind: "pass" };
    }
  }
  // ffmpeg doesn't create folders, and on a new setup no other copy may have made this one yet.
  await mkdir(dirname(outputPath), { recursive: true });

  const temp = `${outputPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp.mp4`;
  const run = async (args: string[], timeoutMs: number, withProgress: boolean) =>
    runFfmpeg(exe, args, {
      signal,
      timeoutMs,
      ...(options.onChild ? { onChild: options.onChild } : {}),
      ...(withProgress && options.onProgress && probe.durationSec
        ? { onProgress: (seconds: number) => options.onProgress!(Math.min(1, seconds / probe.durationSec!)) }
        : {}),
    });

  try {
    if (decision.action === "remux") {
      const result = await run(buildRemuxArgs(sourcePath, temp), MIN_TIMEOUT_MS, false);
      if (result.aborted) return { kind: "aborted" };
      if (result.timedOut) return { kind: "timeout" };
      const size = result.ok ? await sizeOf(temp) : null;
      if (size === null) return { kind: "failed", reason: "remux failed" };
      await rename(temp, outputPath);
      return { kind: "file", size };
    }

    const timeoutMs = transcodeTimeoutMs(probe);
    let codec = chooseCodec(probe, options.gpu, options.gpuAllVideos);
    let result = await run(buildTranscodeArgs({ source: sourcePath, output: temp, probe, spec, codec, threads: options.threads }), timeoutMs, true);
    if (!result.ok && !result.aborted && !result.timedOut && codec !== "libx264") {
      // A hardware encoder can refuse an unusual clip; the CPU encoder takes anything.
      await rm(temp, { force: true }).catch(() => {});
      codec = "libx264";
      result = await run(buildTranscodeArgs({ source: sourcePath, output: temp, probe, spec, codec, threads: options.threads }), timeoutMs, true);
    }
    if (result.aborted) return { kind: "aborted" };
    if (result.timedOut) return { kind: "timeout" };
    const size = result.ok ? await sizeOf(temp) : null;
    if (size === null) return { kind: "failed", reason: `ffmpeg exited with ${result.code ?? "an error"}` };

    // A playable source that the encode did not shrink meaningfully keeps its own pictures: they lose nothing.
    const playable = decision.reason === "heavy" && probe.videoCodec === "h264";
    if (playable && size > options.sourceSize * KEEP_RATIO) {
      await rm(temp, { force: true }).catch(() => {});
      const ext = extensionOf(options.fileName);
      if (ext === "mp4" || ext === "m4v") return { kind: "pass" };
      const remuxed = await run(buildRemuxArgs(sourcePath, temp), MIN_TIMEOUT_MS, false);
      if (remuxed.aborted) return { kind: "aborted" };
      const remuxedSize = remuxed.ok ? await sizeOf(temp) : null;
      if (remuxedSize === null) return { kind: "failed", reason: "remux failed" };
      await rename(temp, outputPath);
      return { kind: "file", size: remuxedSize };
    }
    await rename(temp, outputPath);
    return { kind: "file", size };
  } finally {
    await rm(temp, { force: true }).catch(() => {});
  }
}

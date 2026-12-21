import "server-only";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { cpus } from "node:os";
import { basename, dirname, join } from "node:path";
import { OFFLINE_THUMB_SIZE } from "@grabberx/shared/lib/offline";
import { recordDuration } from "@/server/media-index";
import { evictOldest, listCacheFiles, writeBytesAtomic } from "@/server/offline/cache";
import { runFfmpeg } from "@/server/offline/ffmpeg";
import { loadSharp } from "@/server/offline/images";
import { runQueue } from "@/server/run-queue";
import { globalSingleton } from "@/server/singleton";
import { gatherHome } from "@/server/store";
import { cachedThumbnail } from "@/server/thumbs";
import { durationFromLog, findFfmpeg } from "@/server/video-poster";

/** A thumbnail takes about 8 KB, so this holds those of over 100,000 files. */
export const OFFLINE_THUMBS_MB = 1024;
const CACHE_LIMIT_BYTES = OFFLINE_THUMBS_MB * 1024 * 1024;
const PRUNE_EVERY = 200;
const CAPTURE_TIMEOUT_MS = 20_000;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
/** A phone that saves every thumbnail asks for tens of thousands, and half the processor stays free for the user. */
const CONCURRENCY = Math.max(2, Math.min(4, Math.floor(cpus().length / 2)));

type FileInfo = { size: number; mtimeMs: number };

/** Deletes every thumbnail made for phones. */
export const clearOfflineThumbs = async (): Promise<void> => evictOldest(await listCacheFiles(offlineThumbDir()), 0);

export const offlineThumbDir = () => join(gatherHome(), "offline-thumbs");

function cachePath(fullPath: string, file: FileInfo): string {
  const key = createHash("sha1").update(`${fullPath}|${OFFLINE_THUMB_SIZE}|${file.size}|${Math.floor(file.mtimeMs)}`).digest("hex");
  return join(offlineThumbDir(), `${key}.webp`);
}

export function isGalleryDlRunActive(): boolean {
  return runQueue.list().some((run) => run.status === "running" || run.status === "stopping");
}

const thumbState = () =>
  globalSingleton("offline.thumbs", () => ({
    inFlight: new Map<string, Promise<Buffer | null>>(),
    waiting: [] as (() => void)[],
    running: 0,
    writesSincePrune: 0,
  }));

/**
 * A few thumbnails at a time, and callers asking for the same one share its job. A thumbnail is a small decode
 * at below-normal priority, so it does not wait for a gallery-dl run; waiting is what once made a phone's sync give up
 * whenever a download was running.
 */
function queued(key: string, work: () => Promise<Buffer | null>): Promise<Buffer | null> {
  const state = thumbState();
  let job = state.inFlight.get(key);
  if (job) return job;
  job = (async () => {
    // A finished job hands its place to the next one, so `running` counts places taken.
    if (state.running < CONCURRENCY) state.running += 1;
    else await new Promise<void>((resolve) => state.waiting.push(resolve));
    try {
      return await work();
    } finally {
      const next = state.waiting.shift();
      if (next) next();
      else state.running -= 1;
    }
  })().finally(() => state.inFlight.delete(key));
  state.inFlight.set(key, job);
  return job;
}

async function store(target: string, output: Buffer): Promise<void> {
  await writeBytesAtomic(target, output);
  const state = thumbState();
  if (++state.writesSincePrune >= PRUNE_EVERY) {
    state.writesSincePrune = 0;
    void listCacheFiles(offlineThumbDir())
      .then((files) => evictOldest(files, CACHE_LIMIT_BYTES))
      .catch(() => {});
  }
}

const looksLikeWebp = (bytes: Buffer) => bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";

/** One WebP thumbnail on ffmpeg's stdout, from a picture or from a video's frame at `seekSeconds`. */
async function ffmpegThumb(exe: string, fullPath: string, seekSeconds: string | null) {
  const chunks: Buffer[] = [];
  let size = 0;
  const overflow = new AbortController();
  const args = [
    ...["-hide_banner", "-loglevel", "info", "-nostats", "-nostdin", ...(seekSeconds ? ["-ss", seekSeconds] : [])],
    ...["-threads", "1", "-i", fullPath, "-frames:v", "1", "-an"],
    ...["-vf", `scale=w='min(${OFFLINE_THUMB_SIZE},iw)':h='min(${OFFLINE_THUMB_SIZE},ih)':force_original_aspect_ratio=decrease`],
    ...["-vcodec", "libwebp", "-quality", "70", "-f", "webp", "pipe:1"],
  ];
  const run = await runFfmpeg(exe, args, {
    timeoutMs: CAPTURE_TIMEOUT_MS,
    signal: overflow.signal,
    onStdout: (chunk) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) overflow.abort();
      else chunks.push(chunk);
    },
  });
  const output = run.ok ? Buffer.concat(chunks) : null;
  const seconds = seekSeconds !== null ? durationFromLog(run.stderr) : null;
  return { bytes: output && looksLikeWebp(output) ? output : null, seconds, spawnFailed: run.spawnFailed };
}

async function makeThumbnail(fullPath: string, kind: "image" | "video", file: FileInfo): Promise<Buffer | null> {
  const sharp = await loadSharp();
  // The thumbnail the desktop's grid already has is a cheap downscale, with no original or video to decode.
  const inputs = sharp ? [await cachedThumbnail(fullPath, 480, file), kind === "image" ? fullPath : null] : [];
  for (const input of inputs) {
    if (!sharp || !input) continue;
    try {
      return await sharp(input, { failOn: "none" })
        .rotate()
        .resize({ width: OFFLINE_THUMB_SIZE, height: OFFLINE_THUMB_SIZE, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 70 })
        .toBuffer();
    } catch {
      // The original, or ffmpeg, may decode what this one can't.
    }
  }
  const ffmpeg = await findFfmpeg();
  if (!ffmpeg) return null;
  if (kind === "image") return (await ffmpegThumb(ffmpeg, fullPath, null)).bytes;
  // A clip shorter than the seek has no frame there, so fall back to the first one.
  const first = await ffmpegThumb(ffmpeg, fullPath, "0.1");
  const picked = first.bytes || first.spawnFailed ? first : await ffmpegThumb(ffmpeg, fullPath, "0");
  const seconds = picked.seconds ?? first.seconds;
  if (seconds !== null) {
    void recordDuration(dirname(fullPath), { name: basename(fullPath), size: file.size, mtimeMs: file.mtimeMs, kind: "video" }, seconds).catch(() => {});
  }
  return picked.bytes;
}

export type OfflineThumbOutcome =
  | { status: "ok"; bytes: Buffer }
  | { status: "unavailable"; fallback: "canvas" | "placeholder" };

/** A 320 px WebP thumbnail for an image or video, cached under `.gather/offline-thumbs/`. */
export async function getOfflineThumbnail(fullPath: string, kind: "image" | "video", file: FileInfo): Promise<OfflineThumbOutcome> {
  const target = cachePath(fullPath, file);
  const held = () => readFile(target).catch(() => null);
  const bytes =
    (await held()) ??
    (await queued(target, async () => {
      const again = await held();
      if (again) return again;
      const output = await makeThumbnail(fullPath, kind, file);
      if (output) await store(target, output);
      return output;
    }));
  if (bytes) return { status: "ok", bytes };
  return { status: "unavailable", fallback: kind === "image" ? "canvas" : "placeholder" };
}

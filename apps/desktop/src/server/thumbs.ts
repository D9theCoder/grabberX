import "server-only";
import { createHash } from "node:crypto";
import { access, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { THUMBS_TRIM_TO } from "@grabberx/shared/lib/storage";
import { mapLimit } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, getSettings } from "@/server/store";

export const THUMB_SIZES = [240, 480] as const;
export type ThumbSize = (typeof THUMB_SIZES)[number];
type FileInfo = { size: number; mtimeMs: number };

const MB = 1024 * 1024;
/** A full cache is brought down to this share of its limit, so the next thumbnail doesn't start it again. */
const PRUNE_TO = THUMBS_TRIM_TO;
/** The warmer leaves the rest to what the user looks at. Below `PRUNE_TO`, so it never causes a cleanup by itself. */
const WARM_TO = 0.85;
/** About 1,500 thumbnails of 480 px: several screens of scrolling, served without touching the disk. */
const HOT_LIMIT_BYTES = 48 * 1024 * 1024;
const POSTER_MAX_BYTES = 2 * 1024 * 1024;

type Sharp = typeof import("sharp").default;

let sharpModule: Promise<Sharp | null> | null = null;

/** sharp ships native binaries. If they fail to load, thumbnails switch off and the grid scales the original. */
export function loadSharp(): Promise<Sharp | null> {
  sharpModule ??= import("sharp")
    .then((module) => {
      // sharp keeps decoded files in a cache and holds their handles; on Windows that blocks deleting or moving them.
      module.default.cache(false);
      // libvips threads per image. The gate below already runs a few images at once; more threads each only
      // starve the file reads that page loads wait on.
      module.default.concurrency(2);
      return module.default;
    })
    .catch((error: unknown) => {
      console.error("grabberX: sharp could not be loaded, thumbnails are off.", error);
      return null;
    });
  return sharpModule;
}

export function parseThumbSize(raw: string | null): ThumbSize | null {
  return THUMB_SIZES.find((size) => size === Number(raw)) ?? null;
}

export function thumbCacheDir(): string {
  return join(gatherHome(), "thumbs");
}

const keyed = (path: string, size: ThumbSize, file: FileInfo) =>
  join(thumbCacheDir(), `${createHash("sha1").update(`${path}|${size}|${file.size}|${Math.floor(file.mtimeMs)}`).digest("hex")}.webp`);

/**
 * Named after the file's name, size and modified time, not its folder: an account that is renamed, or a library that
 * is moved, keeps its thumbnails, and an edited file never serves an old one.
 */
const cachePath = (fullPath: string, size: ThumbSize, file: FileInfo) => keyed(basename(fullPath), size, file);

const MAX_NO_LEGACY = 5_000;

/** Up to 1.1.19 the name came from the whole path. A thumbnail found under that name takes its new one. */
async function adopt(fullPath: string, cached: string, size: ThumbSize, file: FileInfo): Promise<boolean> {
  const { noLegacy } = thumbState();
  if (noLegacy.has(cached)) return false;
  const moved = await rename(keyed(fullPath, size, file), cached).then(() => true, () => false);
  if (!moved) {
    if (noLegacy.size >= MAX_NO_LEGACY) noLegacy.clear();
    noLegacy.add(cached);
  }
  return moved;
}

const limitBytes = async () => (await getSettings()).thumbCacheMB * MB;

/**
 * Deletes the thumbnails used longest ago once the cache is over its limit, and counts what is left. Reading the whole
 * folder takes a while, so it runs once to learn the size, and then only when the running total passes the limit.
 */
export async function pruneThumbCache(limit?: number): Promise<void> {
  const state = thumbState();
  state.pruning ??= prune(limit ?? (await limitBytes())).finally(() => {
    state.pruning = null;
  });
  return state.pruning;
}

async function prune(limit: number): Promise<void> {
  const dir = thumbCacheDir();
  const names = await readdir(dir).catch(() => []);
  const found = await mapLimit(names, 8, async (name) => {
    const info = await stat(join(dir, name)).catch(() => null);
    return info ? { path: join(dir, name), size: info.size, mtimeMs: info.mtimeMs } : null;
  });
  const files = found.filter((entry) => entry !== null).sort((a, b) => a.mtimeMs - b.mtimeMs);
  let total = files.reduce((sum, entry) => sum + entry.size, 0);
  if (total > limit) {
    for (const entry of files) {
      if (total <= limit * PRUNE_TO) break;
      await rm(entry.path, { force: true });
      forgetHot(entry.path);
      total -= entry.size;
    }
  }
  thumbState().cacheBytes = total;
}

/** Deletes every thumbnail, the ones held in memory too. One being made now is kept once it is done. */
export async function clearThumbCache(): Promise<void> {
  // A cleanup under way would otherwise count what is gone.
  await thumbState().pruning;
  await pruneThumbCache(0);
  thumbState().marked.clear();
  thumbState().noLegacy.clear();
}

/** Whether the background warmer may add a thumbnail nobody asked for. */
export async function roomToWarm(): Promise<boolean> {
  if (thumbState().cacheBytes === null) await pruneThumbCache();
  return (thumbState().cacheBytes ?? 0) < (await limitBytes()) * WARM_TO;
}

export type Priority = "now" | "idle";

/**
 * Decoding is the expensive part. Requests from the grid ("now") always go before the background warmer
 * ("idle"), and the warmer never holds more than one slot, so a page never waits behind a warm-up.
 */
class Gate {
  private active = 0;
  private activeIdle = 0;
  private readonly waiting: Record<Priority, Array<() => void>> = { now: [], idle: [] };

  constructor(private readonly limit: number) {}

  async run<T>(priority: Priority, task: () => Promise<T>): Promise<T> {
    await new Promise<void>((resolve) => {
      this.waiting[priority].push(resolve);
      this.pump();
    });
    try {
      return await task();
    } finally {
      this.active -= 1;
      if (priority === "idle") this.activeIdle -= 1;
      this.pump();
    }
  }

  get busy(): boolean {
    return this.active > this.activeIdle || this.waiting.now.length > 0;
  }

  private pump() {
    while (this.active < this.limit) {
      let next = this.waiting.now.shift();
      if (!next) {
        if (this.activeIdle >= 1) return;
        next = this.waiting.idle.shift();
        if (!next) return;
        this.activeIdle += 1;
      }
      this.active += 1;
      next();
    }
  }
}

// The gate and in-flight map live on globalThis: Next can load this module in more than one chunk, and the
// grid and the warmer must share one gate for the warmer to step aside.
const thumbState = () =>
  globalSingleton("thumbs", () => ({
    gate: new Gate(3),
    inFlight: new Map<string, Promise<Buffer | null>>(),
    /** The cache's size on disk, kept as thumbnails are added; null until it was read once. */
    cacheBytes: null as number | null,
    pruning: null as Promise<void> | null,
    /** Thumbnails already marked as used since the start, so a scroll marks each file once. */
    marked: new Set<string>(),
    /** The thumbnails used last, by cache path, oldest first. */
    hot: new Map<string, Buffer>(),
    hotBytes: 0,
    /** Cache folders already made, so a write doesn't ask for them again. */
    madeDirs: new Set<string>(),
    /** Cache paths already checked for a pre-1.1.19 legacy file, so misses skip repeated SHA-1 + rename syscalls. */
    noLegacy: new Set<string>(),
  }));

function forgetHot(cached: string): void {
  const state = thumbState();
  const bytes = state.hot.get(cached);
  if (!bytes) return;
  state.hot.delete(cached);
  state.hotBytes -= bytes.length;
}

function keepHot(cached: string, bytes: Buffer): void {
  forgetHot(cached);
  const state = thumbState();
  state.hot.set(cached, bytes);
  state.hotBytes += bytes.length;
  for (const oldest of state.hot.keys()) {
    if (state.hotBytes <= HOT_LIMIT_BYTES) break;
    forgetHot(oldest);
  }
}

/**
 * A thumbnail from memory or the disk cache, or null. The path carries the media file's size and modified time,
 * so what is held under it can't belong to an older version of the file. A read marks it as used, by its modified
 * time, which is what decides what a full cache drops first.
 */
async function readThumb(cached: string): Promise<Buffer | null> {
  const { hot } = thumbState();
  const held = hot.get(cached);
  if (held) {
    hot.delete(cached);
    hot.set(cached, held);
    return held;
  }
  const bytes = await readFile(cached).catch(() => null);
  // A write that finished while the file was being read holds the newer bytes.
  const written = hot.get(cached);
  if (written) return written;
  if (bytes) {
    keepHot(cached, bytes);
    markUsed(cached);
  }
  return bytes;
}

/** A long tray session opens many thumbnails; past this the set starts over, and a file is only touched once more. */
const MAX_MARKED = 50_000;

function markUsed(cached: string): void {
  const { marked } = thumbState();
  if (marked.has(cached)) return;
  if (marked.size >= MAX_MARKED) marked.clear();
  marked.add(cached);
  const now = new Date();
  void utimes(cached, now, now).catch(() => {});
}

/** True while the grid is asking for thumbnails; the warmer waits. */
export function thumbnailsBusy(): boolean {
  return thumbState().gate.busy;
}

/** `usedAt` is how recently used it counts as: one made ahead of time counts as old as its file. */
async function store(cached: string, output: Buffer, usedAt?: number) {
  const dir = thumbCacheDir();
  const state = thumbState();
  const makeDir = async () => {
    await mkdir(dir, { recursive: true });
    state.madeDirs.add(dir);
  };
  if (!state.madeDirs.has(dir)) await makeDir();
  const temp = `${cached}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await writeFile(temp, output);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    // The cache folder was deleted while the app ran.
    await makeDir();
    await writeFile(temp, output);
  }
  if (usedAt !== undefined) await utimes(temp, usedAt / 1000, usedAt / 1000).catch(() => {});
  else {
    if (state.marked.size >= MAX_MARKED) state.marked.clear();
    state.marked.add(cached);
  }
  await rename(temp, cached).catch(() => rm(temp, { force: true }));
  keepHot(cached, output);
  if (state.cacheBytes !== null) state.cacheBytes += output.length;
  if (state.cacheBytes === null || state.cacheBytes > (await limitBytes())) void pruneThumbCache().catch(() => {});
}

export async function hasThumbnail(fullPath: string, size: ThumbSize, file: FileInfo) {
  const cached = cachePath(fullPath, size, file);
  if (thumbState().hot.has(cached)) return true;
  return (await access(cached).then(() => true, () => false)) || adopt(fullPath, cached, size, file);
}

/** A cached thumbnail only, never a new one. Video posters come from a browser capture or the ffmpeg warmer. */
export async function cachedThumbnail(fullPath: string, size: ThumbSize, file: FileInfo) {
  const cached = cachePath(fullPath, size, file);
  return (await readThumb(cached)) ?? ((await adopt(fullPath, cached, size, file)) ? readThumb(cached) : null);
}

/** True when sharp loaded; the warmer skips work that would be thrown away. */
export async function thumbnailsAvailable(): Promise<boolean> {
  return (await loadSharp()) !== null;
}

const toWebp = (image: ReturnType<Sharp>, side: number) =>
  image.resize({ width: side, height: side, fit: "inside", withoutEnlargement: true }).webp({ quality: 72, effort: 2 }).toBuffer();

/** Returns WebP bytes, or null when thumbnails are unavailable (sharp missing, or the file can't be decoded). */
export async function getThumbnail(fullPath: string, size: ThumbSize, file: FileInfo, priority: Priority = "now"): Promise<Buffer | null> {
  const cached = cachePath(fullPath, size, file);
  const hit = await cachedThumbnail(fullPath, size, file);
  if (hit) return hit;

  // Two tiles (or the grid and the warmer) asking for the same thumbnail share one decode.
  const state = thumbState();
  const running = state.inFlight.get(cached);
  if (running) return running;
  const job = state.gate
    .run(priority, async () => {
      const again = await readThumb(cached);
      if (again) return again;
      const sharp = await loadSharp();
      if (sharp === null) return null;
      let output: Buffer;
      try {
        output = await toWebp(sharp(fullPath, { failOn: "none" }).rotate(), size);
      } catch (error) {
        console.error("grabberX: could not make a thumbnail.", error);
        return null;
      }
      await store(cached, output, priority === "idle" ? file.mtimeMs : undefined);
      return output;
    })
    .finally(() => state.inFlight.delete(cached));
  state.inFlight.set(cached, job);
  return job;
}

/**
 * Stores a video's poster frame, captured by a browser or the ffmpeg warmer. The bytes are decoded and
 * re-encoded, so whatever the source sends, only a real image of at most 480 px lands in the cache. Returns
 * the stored WebP length, or null when the bytes aren't a usable image.
 */
export async function savePoster(fullPath: string, file: FileInfo, bytes: Uint8Array, priority: Priority = "now"): Promise<number | null> {
  if (bytes.length === 0 || bytes.length > POSTER_MAX_BYTES) return null;
  const sharp = await loadSharp();
  if (sharp === null) return null;
  try {
    const output = await thumbState().gate.run(priority, () => toWebp(sharp(bytes, { failOn: "error", limitInputPixels: 4096 * 4096 }), 480));
    await store(cachePath(fullPath, 480, file), output, priority === "idle" ? file.mtimeMs : undefined);
    return output.length;
  } catch {
    return null;
  }
}

/** Width and height of an image from its header, without decoding it. Null for anything sharp can't read. */
export async function readDimensions(fullPath: string): Promise<[number, number] | null> {
  const sharp = await loadSharp();
  if (sharp === null) return null;
  try {
    const meta = await sharp(fullPath, { failOn: "none" }).metadata();
    const rotated = (meta.orientation ?? 1) >= 5;
    const width = rotated ? meta.height : meta.width;
    const height = rotated ? meta.width : meta.height;
    return width && height ? [width, height] : null;
  } catch {
    return null;
  }
}

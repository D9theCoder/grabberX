import "server-only";
import { createHash } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import type { DriveFileEntry } from "@/lib/drive";
import { downloadDriveRange, downloadDriveToFile, fetchDriveThumbnail } from "@/server/drive/client";
import { getDriveSettings } from "@/server/drive/settings";
import { mapLimit } from "@/server/pool";
import { gatherHome } from "@/server/store";
import type { ThumbSize } from "@/server/thumbs";

/** Aligned chunk size for remote video streaming & seeking (2 MB). */
export const DRIVE_CHUNK_BYTES = 2 * 1024 * 1024;
const PRUNE_EVERY = 24;

interface CacheRuntime {
  home: string;
  inFlightFiles: Map<string, Promise<string>>;
  inFlightChunks: Map<string, Promise<string>>;
  inFlightThumbs: Map<string, Promise<Buffer | null>>;
  writes: number;
}

const CACHE_RUNTIME = Symbol.for("gather.drive.cache");

function cacheRuntime(): CacheRuntime {
  const holder = globalThis as unknown as Record<symbol, CacheRuntime | undefined>;
  const home = gatherHome();
  const existing = holder[CACHE_RUNTIME];
  if (existing && existing.home === home) return existing;
  const fresh: CacheRuntime = {
    home,
    inFlightFiles: new Map(),
    inFlightChunks: new Map(),
    inFlightThumbs: new Map(),
    writes: 0,
  };
  holder[CACHE_RUNTIME] = fresh;
  return fresh;
}

export function driveCacheRoot(): string {
  return join(gatherHome(), "drive-cache");
}

function filesDir(): string {
  return join(driveCacheRoot(), "files");
}

function chunksDir(): string {
  return join(driveCacheRoot(), "chunks");
}

function thumbsDir(): string {
  return join(driveCacheRoot(), "thumbs");
}

function safeId(fileId: string): string {
  return createHash("sha1").update(fileId).digest("hex");
}

function cachedFilePath(entry: Pick<DriveFileEntry, "fileId" | "name">): string {
  const ext = extname(entry.name).toLowerCase().replace(/[^.a-z0-9]/g, "") || ".bin";
  return join(filesDir(), `${safeId(entry.fileId)}${ext}`);
}

function chunkPath(fileId: string, chunkIndex: number): string {
  return join(chunksDir(), `${safeId(fileId)}_${chunkIndex}.bin`);
}

function thumbPath(fileId: string, size: ThumbSize): string {
  return join(thumbsDir(), `${safeId(fileId)}_${size}.webp`);
}

function touchMtime(filePath: string): void {
  const now = new Date();
  void utimes(filePath, now, now).catch(() => {});
}

async function listCacheEntries(): Promise<Array<{ path: string; size: number; mtimeMs: number }>> {
  const dirs = [filesDir(), chunksDir(), thumbsDir()];
  const all: Array<{ path: string; size: number; mtimeMs: number }> = [];
  for (const dir of dirs) {
    const names = await readdir(/*turbopackIgnore: true*/ dir).catch(() => []);
    const infos = await mapLimit(names, 8, async (name) => {
      if (name.endsWith(".tmp")) return null;
      const full = join(/*turbopackIgnore: true*/ dir, name);
      const info = await stat(full).catch(() => null);
      return info?.isFile() ? { path: full, size: info.size, mtimeMs: info.mtimeMs } : null;
    });
    for (const info of infos) if (info) all.push(info);
  }
  return all;
}

export async function getDriveCacheBytes(): Promise<number> {
  const entries = await listCacheEntries();
  return entries.reduce((sum, entry) => sum + entry.size, 0);
}

/** Evicts oldest cached Drive files/chunks/thumbs once total exceeds `cacheLimitMB`. Never touches the user's library. */
export async function pruneDriveCache(limitBytes?: number): Promise<void> {
  const limit = limitBytes ?? (await getDriveSettings()).cacheLimitMB * 1024 * 1024;
  const entries = await listCacheEntries();
  let total = entries.reduce((sum, entry) => sum + entry.size, 0);
  if (total <= limit) return;
  entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
  for (const entry of entries) {
    if (total <= limit) break;
    await rm(entry.path, { force: true }).catch(() => {});
    total -= entry.size;
  }
}

function noteWrite(): void {
  const rt = cacheRuntime();
  rt.writes += 1;
  if (rt.writes >= PRUNE_EVERY) {
    rt.writes = 0;
    void pruneDriveCache().catch(() => {});
  }
}

export async function clearDriveCache(): Promise<void> {
  await rm(driveCacheRoot(), { recursive: true, force: true });
}

/** Returns the local cached path if the full file is already on disk, else null. */
export async function findCachedDriveFile(entry: Pick<DriveFileEntry, "fileId" | "name" | "size">): Promise<string | null> {
  const full = cachedFilePath(entry);
  const info = await stat(full).catch(() => null);
  if (info?.isFile() && info.size === entry.size) {
    touchMtime(full);
    return full;
  }
  return null;
}

/** Downloads the full Drive file into the local cache (coalescing concurrent requests) and returns its path. */
export async function getCachedOrFetchDriveFile(entry: DriveFileEntry): Promise<string> {
  const existing = await findCachedDriveFile(entry);
  if (existing) return existing;

  const rt = cacheRuntime();
  const running = rt.inFlightFiles.get(entry.fileId);
  if (running) return running;

  const task = (async () => {
    await mkdir(filesDir(), { recursive: true });
    const dest = cachedFilePath(entry);
    await downloadDriveToFile(entry.fileId, dest);
    noteWrite();
    return dest;
  })().finally(() => {
    rt.inFlightFiles.delete(entry.fileId);
  });
  rt.inFlightFiles.set(entry.fileId, task);
  return task;
}

async function getOrFetchChunk(entry: DriveFileEntry, chunkIndex: number): Promise<string> {
  const file = chunkPath(entry.fileId, chunkIndex);
  const cStart = chunkIndex * DRIVE_CHUNK_BYTES;
  const cEnd = Math.min(entry.size - 1, cStart + DRIVE_CHUNK_BYTES - 1);
  const expected = cEnd - cStart + 1;
  const info = await stat(file).catch(() => null);
  if (info?.isFile() && info.size === expected) {
    touchMtime(file);
    return file;
  }

  const rt = cacheRuntime();
  const key = `${entry.fileId}:${chunkIndex}`;
  const running = rt.inFlightChunks.get(key);
  if (running) return running;

  const task = (async () => {
    await mkdir(chunksDir(), { recursive: true });
    const bytes = await downloadDriveRange(entry.fileId, cStart, cEnd);
    const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await writeFile(temp, bytes);
    await rename(temp, file).catch(() => rm(temp, { force: true }));
    noteWrite();
    return file;
  })().finally(() => {
    rt.inFlightChunks.delete(key);
  });
  rt.inFlightChunks.set(key, task);
  return task;
}

async function readSlice(filePath: string, offset: number, length: number): Promise<Buffer> {
  const handle = await open(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(length);
    let read = 0;
    while (read < length) {
      const { bytesRead } = await handle.read(buf, read, length - read, offset + read);
      if (bytesRead <= 0) break;
      read += bytesRead;
    }
    return read === length ? buf : buf.subarray(0, read);
  } finally {
    await handle.close();
  }
}

/**
 * Reads an exact byte range `[start, end]` of a Drive-only file, using the full cached file if present,
 * otherwise fetching and caching 2 MB aligned chunks on demand so video seeking is instant.
 */
export async function readDriveFileRange(entry: DriveFileEntry, start: number, end: number): Promise<Buffer> {
  if (entry.size === 0 || end < start) return Buffer.alloc(0);
  const clampedEnd = Math.min(end, entry.size - 1);
  const totalLen = clampedEnd - start + 1;

  // 1. Fast path: full file already cached locally.
  const full = await findCachedDriveFile(entry);
  if (full) return readSlice(full, start, totalLen);

  // 2. Small files (<= 2 MB) are cached whole so subsequent reads hit one file.
  if (entry.size <= DRIVE_CHUNK_BYTES) {
    const cached = await getCachedOrFetchDriveFile(entry);
    return readSlice(cached, start, totalLen);
  }

  // 3. Large files (videos): read from 2 MB aligned chunk cache, fetching only missing chunks.
  const firstChunk = Math.floor(start / DRIVE_CHUNK_BYTES);
  const lastChunk = Math.floor(clampedEnd / DRIVE_CHUNK_BYTES);
  const parts: Buffer[] = [];
  for (let idx = firstChunk; idx <= lastChunk; idx++) {
    const chunkFile = await getOrFetchChunk(entry, idx);
    const cStart = idx * DRIVE_CHUNK_BYTES;
    const sliceStart = Math.max(0, start - cStart);
    const sliceEnd = Math.min(DRIVE_CHUNK_BYTES - 1, clampedEnd - cStart);
    parts.push(await readSlice(chunkFile, sliceStart, sliceEnd - sliceStart + 1));
  }
  return parts.length === 1 ? parts[0]! : Buffer.concat(parts);
}

async function encodeWebpThumb(input: Buffer | string, size: ThumbSize): Promise<Buffer | null> {
  try {
    const sharp = (await import("sharp")).default;
    sharp.cache(false);
    return await sharp(input, { failOn: "none" })
      .rotate()
      .resize({ width: size, height: size, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
  } catch {
    return null;
  }
}

/** Returns a cached or freshly-built WebP thumbnail for a Drive-only image or video. */
export async function getDriveThumbnail(entry: DriveFileEntry, size: ThumbSize): Promise<Buffer | null> {
  const dest = thumbPath(entry.fileId, size);
  const existing = await readFile(dest).catch(() => null);
  if (existing) {
    touchMtime(dest);
    return existing;
  }

  const rt = cacheRuntime();
  const key = `${entry.fileId}:${size}`;
  const running = rt.inFlightThumbs.get(key);
  if (running) return running;

  const task = (async (): Promise<Buffer | null> => {
    let webp: Buffer | null = null;
    if (entry.thumbnailLink) {
      const remoteThumb = await fetchDriveThumbnail(entry.thumbnailLink);
      if (remoteThumb) webp = await encodeWebpThumb(remoteThumb, size);
    }
    if (!webp && entry.kind === "image") {
      const localFile = await getCachedOrFetchDriveFile(entry);
      webp = await encodeWebpThumb(localFile, size);
    }
    if (!webp) return null;
    await mkdir(thumbsDir(), { recursive: true });
    const temp = `${dest}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await writeFile(temp, webp);
    await rename(temp, dest).catch(() => rm(temp, { force: true }));
    noteWrite();
    return webp;
  })().finally(() => {
    rt.inFlightThumbs.delete(key);
  });
  rt.inFlightThumbs.set(key, task);
  return task;
}

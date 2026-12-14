import "server-only";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { extname, join } from "node:path";
import { Readable } from "node:stream";
import type { DriveFileEntry } from "@grabberx/shared/lib/drive";
import { downloadDriveRange, downloadDriveToFile, fetchDriveThumbnail } from "@/server/drive/client";
import { decryptStream, DriveKeyError, fileCipher, HEADER_BYTES } from "@/server/drive/crypto";
import type { FileCipher } from "@/server/drive/crypto";
import { loadDriveKeyring } from "@/server/drive/keys";
import { SEALED_THUMB_SIZE } from "@/server/drive/sealed";
import { getDriveSettings } from "@/server/drive/settings";
import { mapLimit } from "@/server/pool";
import { gatherHome } from "@/server/store";
import type { ThumbSize } from "@/server/thumbs";

/** Aligned chunk size for remote video streaming & seeking (2 MB). */
export const DRIVE_CHUNK_BYTES = 2 * 1024 * 1024;
/** Streaming read slice size per pull so memory stays O(1) regardless of file size. */
const STREAM_SLICE_BYTES = 256 * 1024;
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
    const through = entry.sealed ? decryptStream(await cipherOf(entry)) : undefined;
    await downloadDriveToFile(entry.fileId, dest, through);
    noteWrite();
    return dest;
  })().finally(() => {
    rt.inFlightFiles.delete(entry.fileId);
  });
  rt.inFlightFiles.set(entry.fileId, task);
  return task;
}

/** The cache holds files as they are, so only what comes from Drive is ever decrypted. */
async function cipherOf(entry: DriveFileEntry): Promise<FileCipher> {
  const sealed = entry.sealed!;
  const key = (await loadDriveKeyring()).find(sealed.keyId);
  if (!key) throw new DriveKeyError();
  return fileCipher(key, Buffer.from(sealed.salt, "base64url"), {
    size: entry.size,
    thumbBytes: sealed.thumbBytes,
    blockBytes: sealed.blockBytes,
  });
}

/** Bytes `start..end` of the file itself, from one ranged request whether the copy on Drive is encrypted or not. */
async function downloadFileRange(entry: DriveFileEntry, start: number, end: number): Promise<Buffer> {
  if (!entry.sealed) return downloadDriveRange(entry.fileId, start, end);
  const cipher = await cipherOf(entry);
  const { first, last, from, to } = cipher.span(start, end);
  const plain = cipher.openBlocks(first, last, await downloadDriveRange(entry.fileId, from, to));
  const skip = start - first * entry.sealed.blockBytes;
  return plain.subarray(skip, skip + end - start + 1);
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
    const bytes = await downloadFileRange(entry, cStart, cEnd);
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

/**
 * Streams an exact byte range `[start, end]` of a Drive-only file progressively so video playback,
 * seeking, and full downloads start after at most one 2 MB chunk and keep memory usage O(1).
 * Eagerly fetches the first needed chunk before returning so Drive auth/404/offline errors surface
 * as proper HTTP status codes rather than mid-stream failures.
 */
export async function streamDriveFileRange(
  entry: DriveFileEntry,
  start: number,
  end: number,
): Promise<ReadableStream<Uint8Array>> {
  if (entry.size === 0 || end < start) {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
  }
  const clampedEnd = Math.min(end, entry.size - 1);

  // 1. Fast path: full file already cached locally.
  const full = await findCachedDriveFile(entry);
  if (full) {
    return Readable.toWeb(createReadStream(/*turbopackIgnore: true*/ full, { start, end: clampedEnd })) as unknown as ReadableStream<Uint8Array>;
  }

  // 2. Small files (<= 2 MB) are cached whole so subsequent reads hit one file.
  if (entry.size <= DRIVE_CHUNK_BYTES) {
    const cached = await getCachedOrFetchDriveFile(entry);
    return Readable.toWeb(createReadStream(/*turbopackIgnore: true*/ cached, { start, end: clampedEnd })) as unknown as ReadableStream<Uint8Array>;
  }

  // 3. Large files (videos): fetch only the first needed 2 MB chunk up front, then stream on demand.
  const firstChunk = Math.floor(start / DRIVE_CHUNK_BYTES);
  const firstChunkFile = await getOrFetchChunk(entry, firstChunk);

  let chunkIdx = firstChunk;
  let chunkFile: string | null = firstChunkFile;
  let handle: FileHandle | null = null;
  let chunkOffset = start - firstChunk * DRIVE_CHUNK_BYTES;
  let remaining = clampedEnd - start + 1;
  let cancelled = false;

  const closeHandle = async (): Promise<void> => {
    const current = handle;
    handle = null;
    if (current) await current.close().catch(() => {});
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (cancelled || remaining <= 0) {
          await closeHandle();
          if (!cancelled) controller.close();
          return;
        }
        if (!chunkFile) {
          chunkFile = await getOrFetchChunk(entry, chunkIdx);
          if (cancelled) return;
        }
        if (!handle) {
          handle = await open(/*turbopackIgnore: true*/ chunkFile, "r");
          if (cancelled) {
            await closeHandle();
            return;
          }
        }
        const chunkLen = Math.min(DRIVE_CHUNK_BYTES, entry.size - chunkIdx * DRIVE_CHUNK_BYTES);
        const toRead = Math.min(STREAM_SLICE_BYTES, chunkLen - chunkOffset, remaining);
        const buf = Buffer.allocUnsafe(toRead);
        let filled = 0;
        while (filled < toRead) {
          const { bytesRead } = await handle.read(buf, filled, toRead - filled, chunkOffset + filled);
          if (bytesRead <= 0) break;
          filled += bytesRead;
        }
        if (cancelled) {
          await closeHandle();
          return;
        }
        if (filled === 0) {
          await closeHandle();
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, filled));
        chunkOffset += filled;
        remaining -= filled;
        if (remaining <= 0) {
          await closeHandle();
          controller.close();
        } else if (chunkOffset >= chunkLen) {
          await closeHandle();
          chunkFile = null;
          chunkIdx += 1;
          chunkOffset = 0;
        }
      } catch (error) {
        await closeHandle();
        if (!cancelled) controller.error(error);
      }
    },
    async cancel() {
      cancelled = true;
      await closeHandle();
    },
  });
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

/** Drive can't draw a preview of an encrypted copy, so it carries its own right after the header: one small request. */
async function sealedThumbnail(entry: DriveFileEntry, size: ThumbSize): Promise<Buffer | null> {
  const { thumbBytes } = entry.sealed!;
  if (thumbBytes === 0) return null;
  const cipher = await cipherOf(entry);
  const stored = cipher.openThumbnail(await downloadDriveRange(entry.fileId, HEADER_BYTES, HEADER_BYTES + thumbBytes - 1));
  return size === SEALED_THUMB_SIZE ? stored : encodeWebpThumb(stored, size);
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
    if (entry.sealed) {
      webp = await sealedThumbnail(entry, size);
    } else if (entry.thumbnailLink) {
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

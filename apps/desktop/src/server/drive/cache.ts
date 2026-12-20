import "server-only";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat, utimes } from "node:fs/promises";
import { extname, join } from "node:path";
import { Readable } from "node:stream";
import type { DriveFileEntry } from "@grabberx/shared/lib/drive";
import { downloadDriveRange, downloadDriveToFile, fetchDriveThumbnail } from "@/server/drive/client";
import { decryptStream, DriveKeyError, fileCipher, HEADER_BYTES } from "@/server/drive/crypto";
import type { FileCipher } from "@/server/drive/crypto";
import { loadDriveKeyring } from "@/server/drive/keys";
import { SEALED_THUMB_SIZE } from "@/server/drive/sealed";
import { isDriveCatalogReadable, listDriveAccountFiles } from "@/server/drive/catalog";
import { getDriveSettings, perHome } from "@/server/drive/settings";
import { evictOldest, listCacheFiles, writeBytesAtomic } from "@/server/offline/cache";
import { loadSharp } from "@/server/offline/images";
import { gatherHome } from "@/server/store";
import type { ThumbSize } from "@/server/thumbs";

/** Aligned chunk size for remote video streaming & seeking (2 MB). */
const DRIVE_CHUNK_BYTES = 2 * 1024 * 1024;
/** Streaming read slice size per pull so memory stays O(1) regardless of file size. */
const STREAM_SLICE_BYTES = 256 * 1024;
const PRUNE_EVERY = 24;
/** Chunks fetched while the one before them is being read, so a video doesn't wait for Drive at every 2 MB. */
const CHUNKS_AHEAD = 2;
/** Read before anything is fetched ahead: players open a file several times only to look at its start or end. */
const AHEAD_AFTER_BYTES = 1024 * 1024;

const runtime = () => perHome("drive.cache", () => ({ inFlight: new Map<string, Promise<unknown>>(), writes: 0 }));

export const driveCacheRoot = () => join(gatherHome(), "drive-cache");
const cacheDir = (kind: "files" | "chunks" | "thumbs") => join(driveCacheRoot(), kind);
const safeId = (fileId: string) => createHash("sha1").update(fileId).digest("hex");

function cachedFilePath(entry: Pick<DriveFileEntry, "fileId" | "name">): string {
  const ext = extname(entry.name).toLowerCase().replace(/[^.a-z0-9]/g, "") || ".bin";
  return join(cacheDir("files"), `${safeId(entry.fileId)}${ext}`);
}

/** Marks a cached file as just used, so pruning takes it last. */
function touch(filePath: string): void {
  const now = new Date();
  void utimes(filePath, now, now).catch(() => {});
}

/** Concurrent requests for the same thing share one download. */
function shared<T>(key: string, make: () => Promise<T>): Promise<T> {
  const { inFlight } = runtime();
  let job = inFlight.get(key) as Promise<T> | undefined;
  if (!job) {
    job = make().finally(() => inFlight.delete(key));
    inFlight.set(key, job);
  }
  return job;
}

async function listCacheEntries() {
  return (await Promise.all((["files", "chunks", "thumbs"] as const).map((kind) => listCacheFiles(cacheDir(kind))))).flat();
}

export async function getDriveCacheBytes(): Promise<number> {
  return (await listCacheEntries()).reduce((sum, entry) => sum + entry.size, 0);
}

/** The cached files of the accounts kept whole on this PC, which pruning leaves alone and the limit doesn't count. */
export async function keptDriveFiles(): Promise<{ paths: Set<string>; entries: DriveFileEntry[] }> {
  const entries = (await Promise.all((await getDriveSettings()).keepOnPc.map((account) => listDriveAccountFiles(account)))).flat();
  return { paths: new Set(entries.map((entry) => cachedFilePath(entry))), entries };
}

/** The cache in two parts: what was only opened, which the limit and Clear are about, and the accounts kept whole here. */
export async function driveCacheUse(): Promise<{ opened: number; kept: number }> {
  const [entries, { paths }] = await Promise.all([listCacheEntries(), keptDriveFiles()]);
  const use = { opened: 0, kept: 0 };
  for (const { path, size } of entries) use[paths.has(path) ? "kept" : "opened"] += size;
  return use;
}

/** With the catalog out of reach nothing says which files are kept, so nothing may be deleted. */
const keptFilesKnown = async () => (await getDriveSettings()).keepOnPc.length === 0 || (await isDriveCatalogReadable());

/** Evicts oldest cached Drive files/chunks/thumbs once total exceeds `cacheLimitMB`. Never touches the user's library. */
export async function pruneDriveCache(limitBytes?: number): Promise<void> {
  if (!(await keptFilesKnown())) return;
  const limit = limitBytes ?? (await getDriveSettings()).cacheLimitMB * 1024 * 1024;
  const { paths } = await keptDriveFiles();
  await evictOldest((await listCacheEntries()).filter((entry) => !paths.has(entry.path)), limit);
}

/** Whether a Drive file is in the cache whole, as an account kept on this PC needs. */
export async function isDriveFileCached(entry: Pick<DriveFileEntry, "fileId" | "name" | "size">): Promise<boolean> {
  return (await findCachedDriveFile(entry)) !== null;
}

function noteWrite(): void {
  const state = runtime();
  if (++state.writes < PRUNE_EVERY) return;
  state.writes = 0;
  void pruneDriveCache().catch(() => {});
}

/**
 * Deletes what was only opened. The accounts kept whole on this PC stay, as their files are here by choice, and so does
 * a file still being downloaded.
 */
export async function clearDriveCache(): Promise<void> {
  if (!(await keptFilesKnown())) {
    throw new Error("The Google Drive list couldn't be read just now. Try again in a moment.");
  }
  await pruneDriveCache(0);
}

/** Returns the local cached path if the full file is already on disk, else null. */
async function findCachedDriveFile(entry: Pick<DriveFileEntry, "fileId" | "name" | "size">): Promise<string | null> {
  const full = cachedFilePath(entry);
  const info = await stat(full).catch(() => null);
  if (!info?.isFile() || info.size !== entry.size) return null;
  touch(full);
  return full;
}

/** Downloads the full Drive file into the local cache (coalescing concurrent requests) and returns its path. */
export async function getCachedOrFetchDriveFile(entry: DriveFileEntry): Promise<string> {
  return (
    (await findCachedDriveFile(entry)) ??
    shared(`file:${entry.fileId}`, async () => {
      await mkdir(cacheDir("files"), { recursive: true });
      const dest = cachedFilePath(entry);
      await downloadDriveToFile(entry.fileId, dest, entry.sealed ? decryptStream(await cipherOf(entry)) : undefined);
      noteWrite();
      return dest;
    })
  );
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

async function getOrFetchChunk(entry: DriveFileEntry, index: number): Promise<string> {
  const file = join(cacheDir("chunks"), `${safeId(entry.fileId)}_${index}.bin`);
  const start = index * DRIVE_CHUNK_BYTES;
  const end = Math.min(entry.size, start + DRIVE_CHUNK_BYTES) - 1;
  const info = await stat(file).catch(() => null);
  if (info?.isFile() && info.size === end - start + 1) {
    touch(file);
    return file;
  }
  return shared(`chunk:${entry.fileId}:${index}`, async () => {
    await writeBytesAtomic(file, await downloadFileRange(entry, start, end));
    noteWrite();
    return file;
  });
}

/** Bytes `start..end` chunk by chunk. A player that stops reading leaves at most `CHUNKS_AHEAD` chunks fetched for nothing. */
async function* chunkedRange(entry: DriveFileEntry, start: number, end: number, firstChunk: string) {
  const firstIndex = Math.floor(start / DRIVE_CHUNK_BYTES);
  const lastIndex = Math.floor(end / DRIVE_CHUNK_BYTES);
  let asked = firstIndex;
  for (let at = start; at <= end; ) {
    const index = Math.floor(at / DRIVE_CHUNK_BYTES);
    const file = index === firstIndex ? firstChunk : await getOrFetchChunk(entry, index);
    const base = index * DRIVE_CHUNK_BYTES;
    const before = at;
    const slices = createReadStream(/*turbopackIgnore: true*/ file, {
      start: at - base,
      end: Math.min(end - base, DRIVE_CHUNK_BYTES - 1),
      highWaterMark: STREAM_SLICE_BYTES,
    });
    for await (const slice of slices as AsyncIterable<Buffer>) {
      at += slice.length;
      const ahead = at - start >= AHEAD_AFTER_BYTES ? Math.min(lastIndex, index + CHUNKS_AHEAD) : index;
      for (; asked < ahead; asked += 1) {
        // One that fails is asked for again when it is reached, and only then is an error.
        void getOrFetchChunk(entry, asked + 1).catch(() => {});
      }
      yield slice;
    }
    // A chunk that came back short ends the stream rather than looping on it.
    if (at === before) return;
  }
}

function webStreamOf(pieces: AsyncGenerator<Buffer>): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await pieces.next();
      if (next.done) controller.close();
      else controller.enqueue(new Uint8Array(next.value.buffer, next.value.byteOffset, next.value.byteLength));
    },
    async cancel() {
      await pieces.return(undefined);
    },
  });
}

/**
 * Streams an exact byte range `[start, end]` of a Drive-only file progressively so video playback,
 * seeking, and full downloads start after at most one 2 MB chunk and keep memory usage O(1).
 * Eagerly fetches the first needed chunk before returning so Drive auth/404/offline errors surface
 * as proper HTTP status codes rather than mid-stream failures.
 */
export async function streamDriveFileRange(entry: DriveFileEntry, start: number, end: number): Promise<ReadableStream<Uint8Array>> {
  if (entry.size === 0 || end < start) return new ReadableStream<Uint8Array>({ start: (controller) => controller.close() });
  const last = Math.min(end, entry.size - 1);
  // A file that fits in one chunk is cached whole so later reads hit one file.
  const whole = (await findCachedDriveFile(entry)) ?? (entry.size <= DRIVE_CHUNK_BYTES ? await getCachedOrFetchDriveFile(entry) : null);
  if (whole) {
    return Readable.toWeb(createReadStream(/*turbopackIgnore: true*/ whole, { start, end: last })) as unknown as ReadableStream<Uint8Array>;
  }
  const firstChunk = await getOrFetchChunk(entry, Math.floor(start / DRIVE_CHUNK_BYTES));
  return webStreamOf(chunkedRange(entry, start, last, firstChunk));
}

async function encodeWebpThumb(input: Buffer | string, size: ThumbSize): Promise<Buffer | null> {
  const sharp = await loadSharp();
  if (!sharp) return null;
  try {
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

async function makeThumbnail(entry: DriveFileEntry, size: ThumbSize): Promise<Buffer | null> {
  let webp: Buffer | null = null;
  if (entry.sealed) {
    webp = await sealedThumbnail(entry, size);
  } else if (entry.thumbnailLink) {
    const remote = await fetchDriveThumbnail(entry.thumbnailLink);
    if (remote) webp = await encodeWebpThumb(remote, size);
  }
  if (!webp && entry.kind === "image") webp = await encodeWebpThumb(await getCachedOrFetchDriveFile(entry), size);
  return webp;
}

/** Returns a cached or freshly-built WebP thumbnail for a Drive-only image or video. */
export async function getDriveThumbnail(entry: DriveFileEntry, size: ThumbSize): Promise<Buffer | null> {
  const dest = join(cacheDir("thumbs"), `${safeId(entry.fileId)}_${size}.webp`);
  const existing = await readFile(dest).catch(() => null);
  if (existing) {
    touch(dest);
    return existing;
  }
  return shared(`thumb:${entry.fileId}:${size}`, async () => {
    const webp = await makeThumbnail(entry, size);
    if (webp) {
      await writeBytesAtomic(dest, webp);
      noteWrite();
    }
    return webp;
  });
}

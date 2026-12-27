import "server-only";
import { createHash } from "node:crypto";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import type { MediaFile } from "@grabberx/shared/lib/media-types";
import { readImageSize } from "@/server/image-size";
import { mapLimit, remember, serial } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, readJson, writeAtomic } from "@/server/store";
import { readDimensions } from "@/server/thumbs";
import { readVideoDuration } from "@/server/video-duration";

/**
 * What the gallery needs before it can lay out a folder: each image's size and each video's length.
 * Kept on disk per folder in `.gather/index/`, so a folder opens with its layout ready even after a restart.
 * An entry is valid only while the file's size and modified time match.
 */
interface Entry {
  s: number;
  m: number;
  w?: number;
  h?: number;
  /** Video length in seconds, read from the container header, reported by the browser, or extracted by ffmpeg. */
  d?: number;
  /** Set once the fast container header reader has inspected a video, so unreadable containers are not re-opened. */
  vp?: 1;
}

interface FolderIndex {
  v: 1;
  entries: Record<string, Entry>;
}

export interface FolderMeta {
  dimensions: Record<string, [number, number]>;
  durations: Record<string, number>;
  /** Images whose size isn't known yet. */
  missing: number;
}

/** One entry per media folder. An account has two or more, so a small cap re-reads every index on each pass. */
const MEMORY_MAX = 1024;
const SAVE_DELAY_MS = 1500;
const CONCURRENCY = 8;

// Next can load this module in more than one chunk. The memory map and pending timers live on globalThis so
// the warmer, the media routes and the pages see one index, as the mobile gateway state does.
const indexState = () =>
  globalSingleton("media-index", () => ({
    memory: new Map<string, FolderIndex>(),
    loading: new Map<string, Promise<FolderIndex>>(),
    pendingSaves: new Map<string, { timer: ReturnType<typeof setTimeout>; folder: string; index: FolderIndex }>(),
    write: serial(),
    /** Increments whenever a dimension or duration is added or updated, so cached snapshots notice new metadata. */
    version: 0,
  }));

/** Monotonic counter bumped whenever media metadata (dimensions or durations) changes in memory. */
export function mediaIndexVersion(): number {
  return indexState().version;
}

const folderCacheKey = (folder: string) => (process.platform === "win32" ? folder.toLowerCase() : folder);
const indexFile = (folder: string) => join(gatherHome(), "index", `${createHash("sha1").update(folder.toLowerCase()).digest("hex")}.json`);

function load(folder: string): Promise<FolderIndex> {
  const { memory, loading } = indexState();
  const key = folderCacheKey(folder);
  const hit = memory.get(key);
  if (hit) return Promise.resolve(remember(memory, key, hit, MEMORY_MAX));
  const pending = loading.get(key);
  if (pending) return pending;
  const run = async (isCurrent: () => boolean): Promise<FolderIndex> => {
    const parsed = (await readJson(indexFile(folder))) as FolderIndex | undefined;
    const index: FolderIndex = parsed?.v === 1 && parsed.entries && typeof parsed.entries === "object" ? parsed : { v: 1, entries: {} };
    if (isCurrent()) return remember(memory, key, index, MEMORY_MAX);
    return index;
  };
  const job: Promise<FolderIndex> = run(() => loading.get(key) === job).finally(() => {
    if (loading.get(key) === job) loading.delete(key);
  });
  loading.set(key, job);
  return job;
}

function persist(folder: string, index: FolderIndex): Promise<void> {
  const payload = JSON.stringify(index);
  return indexState()
    .write(() => writeAtomic(indexFile(folder), payload))
    .catch((error: unknown) => console.error("grabberX: could not save the media index.", error));
}

function scheduleSave(folder: string, index: FolderIndex) {
  const { pendingSaves } = indexState();
  const key = folderCacheKey(folder);
  clearTimeout(pendingSaves.get(key)?.timer);
  const timer = setTimeout(() => {
    pendingSaves.delete(key);
    void persist(folder, index);
  }, SAVE_DELAY_MS);
  timer.unref?.();
  pendingSaves.set(key, { timer, folder, index });
}

/** Flushes all pending debounced media-index writes to disk (used on clean shutdown). */
export async function flushMediaIndex(): Promise<void> {
  const { pendingSaves, write } = indexState();
  for (const { timer, folder, index } of pendingSaves.values()) {
    clearTimeout(timer);
    void persist(folder, index);
  }
  pendingSaves.clear();
  await write(() => {});
}

/** Drops in-memory cache and pending saves for a folder tree (e.g. after moving/renaming an account folder). */
export function invalidateMediaIndex(dirPrefix: string): void {
  const { memory, loading, pendingSaves } = indexState();
  const prefix = folderCacheKey(dirPrefix).replace(/[\\/]+$/, "");
  const matches = (key: string) => key === prefix || key.startsWith(`${prefix}\\`) || key.startsWith(`${prefix}/`);
  for (const key of [...memory.keys()]) if (matches(key)) memory.delete(key);
  for (const key of [...loading.keys()]) if (matches(key)) loading.delete(key);
  for (const [key, entry] of [...pendingSaves]) {
    if (!matches(key)) continue;
    clearTimeout(entry.timer);
    pendingSaves.delete(key);
  }
}

/** Keeps the index of folders that moved, given as [from, to]. Call it after `flushMediaIndex`. */
export async function moveMediaIndex(folders: readonly (readonly [string, string])[]): Promise<void> {
  await mapLimit(folders, CONCURRENCY, async ([from, to]) => {
    // `join` leaves the separator a prefix ends with; the index is named by the folder without it.
    const [source, target] = [indexFile(from.replace(/[\\/]+$/, "")), indexFile(to)];
    if (source !== target) await rename(source, target).catch(() => {});
  });
}

const stampOf = (file: MediaFile): Entry => ({ s: file.size, m: Math.floor(file.mtimeMs) });

function fresh(entry: Entry | undefined, file: MediaFile): entry is Entry {
  return entry !== undefined && entry.s === file.size && entry.m === Math.floor(file.mtimeMs);
}

function collect(index: FolderIndex, files: readonly MediaFile[]): FolderMeta {
  const meta: FolderMeta = { dimensions: {}, durations: {}, missing: 0 };
  for (const file of files) {
    const entry = index.entries[file.name];
    if (!fresh(entry, file)) {
      if (file.kind === "image") meta.missing += 1;
      continue;
    }
    if (entry.w && entry.h) meta.dimensions[file.name] = [entry.w, entry.h];
    if (entry.d) meta.durations[file.name] = entry.d;
  }
  return meta;
}

/** What the index already knows, without reading any file. For the first render of a folder. */
export async function knownMeta(folder: string, files: readonly MediaFile[]): Promise<FolderMeta> {
  return collect(await load(folder), files);
}

/** Fills in every missing image size and video duration from fast header reads, then returns the folder's metadata. */
export async function completeMeta(folder: string, files: readonly MediaFile[]): Promise<FolderMeta> {
  const index = await load(folder);
  const todoImages = files.filter((file) => file.kind === "image" && !fresh(index.entries[file.name], file));
  const todoVideos = files.filter((file) => {
    if (file.kind !== "video") return false;
    const entry = index.entries[file.name];
    return !fresh(entry, file) || (entry.d === undefined && !entry.vp);
  });
  let metadataChanged = false;
  await mapLimit(todoImages, CONCURRENCY, async (file) => {
    const full = join(folder, file.name);
    const size = (await readImageSize(full)) ?? (await readDimensions(full));
    const previous = index.entries[file.name];
    index.entries[file.name] = { ...stampOf(file), ...(size ? { w: size[0], h: size[1] } : {}), ...(previous?.d ? { d: previous.d } : {}) };
    if (size) metadataChanged = true;
  });
  await mapLimit(todoVideos, CONCURRENCY, async (file) => {
    const full = join(folder, file.name);
    const seconds = await readVideoDuration(full);
    const previous = index.entries[file.name];
    const kept = fresh(previous, file) ? previous : stampOf(file);
    index.entries[file.name] = { ...kept, vp: 1, ...(seconds !== null ? { d: seconds } : {}) };
    if (seconds !== null && kept.d !== seconds) metadataChanged = true;
  });
  // Files that are gone take their entries with them, so an index never outgrows its folder.
  const names = new Set(files.map((file) => file.name));
  const gone = Object.keys(index.entries).filter((name) => !names.has(name));
  for (const name of gone) delete index.entries[name];
  if (todoImages.length > 0 || todoVideos.length > 0 || gone.length > 0) scheduleSave(folder, index);
  if (metadataChanged) indexState().version += 1;
  return collect(index, files);
}

/**
 * Fills in missing video durations using only the fast container header reader (never spawns ffmpeg, never opens
 * images). Already-probed videos do zero disk I/O. Safe to call with whole folders or subsets.
 */
export async function completeVideoDurations(folder: string, files: readonly MediaFile[]): Promise<FolderMeta> {
  const index = await load(folder);
  const todo = files.filter((file) => {
    if (file.kind !== "video") return false;
    const entry = index.entries[file.name];
    return !fresh(entry, file) || (entry.d === undefined && !entry.vp);
  });
  if (todo.length === 0) return collect(index, files);
  let metadataChanged = false;
  await mapLimit(todo, CONCURRENCY, async (file) => {
    const full = join(folder, file.name);
    const seconds = await readVideoDuration(full);
    const previous = index.entries[file.name];
    const kept = fresh(previous, file) ? previous : stampOf(file);
    index.entries[file.name] = { ...kept, vp: 1, ...(seconds !== null ? { d: seconds } : {}) };
    if (seconds !== null && kept.d !== seconds) metadataChanged = true;
  });
  scheduleSave(folder, index);
  if (metadataChanged) indexState().version += 1;
  return collect(index, files);
}

export async function recordDuration(folder: string, file: MediaFile, seconds: number): Promise<void> {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 60 * 60 * 24) return;
  const rounded = Math.max(0.1, Math.round(seconds * 10) / 10);
  const index = await load(folder);
  const entry = index.entries[file.name];
  const wasFresh = fresh(entry, file);
  const changed = !wasFresh || entry.d !== rounded;
  index.entries[file.name] = { ...(wasFresh ? entry : stampOf(file)), vp: 1, d: rounded };
  if (changed) {
    indexState().version += 1;
    scheduleSave(folder, index);
  }
}

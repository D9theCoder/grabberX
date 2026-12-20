import "server-only";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { retryTransient } from "@/server/fs-retry";
import { mapLimit } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { gatherHome } from "@/server/store";

const SCAN_CONCURRENCY = 8;
/** A temporary file this old is a crash's leftover, not a write in progress. */
const STALE_TEMP_MS = 60 * 60 * 1000;
const CONTENT_TYPES: Record<string, string> = {
  avif: "image/avif",
  webp: "image/webp",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};
/**
 * Every file the copies folder gets from grabberX starts with its key. The user can point the folder anywhere, so
 * nothing else in it is ever read, moved or deleted.
 */
const OUR_FILE = /^[0-9a-f]{40}\./;

const offlineContentType = (ext: string): string | null => CONTENT_TYPES[ext.toLowerCase()] ?? null;

export const tempNameFor = (file: string) => `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;

/** Writes through a temporary name, so a half-written file is never read. */
export async function writeBytesAtomic(file: string, bytes: Buffer): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temp = tempNameFor(file);
  try {
    await writeFile(temp, bytes);
    await retryTransient(() => rename(temp, file));
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

export interface CacheFile {
  path: string;
  size: number;
  mtimeMs: number;
}

/** The files of a cache folder, without the temporary ones still being written. */
export async function listCacheFiles(dir: string): Promise<CacheFile[]> {
  const names = await readdir(/*turbopackIgnore: true*/ dir).catch(() => []);
  const files = await mapLimit(names, SCAN_CONCURRENCY, async (name) => {
    const path = join(/*turbopackIgnore: true*/ dir, name);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile() || (name.endsWith(".tmp") && Date.now() - info.mtimeMs < STALE_TEMP_MS)) return null;
    return { path, size: info.size, mtimeMs: info.mtimeMs };
  });
  return files.filter((file) => file !== null);
}

/** Deletes the files used longest ago until the rest fit in `limitBytes`. */
export async function evictOldest(files: CacheFile[], limitBytes: number): Promise<void> {
  let total = files.reduce((sum, file) => sum + file.size, 0);
  for (const file of files.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
    if (total <= limitBytes) break;
    await rm(file.path, { force: true }).catch(() => {});
    total -= file.size;
  }
}

export function defaultOfflineCacheDir(): string {
  return join(gatherHome(), "offline-files");
}

// Settings are async and the cache asks for its folder synchronously, so the saved value is mirrored here.
const chosenDir = () => globalSingleton("offline.cache-dir", () => ({ dir: undefined as string | undefined }));

/** The folder in the settings, or the default when it is empty. */
export function offlineFilesCacheDir(): string {
  return chosenDir().dir || defaultOfflineCacheDir();
}

/** Called every time the settings are read or written. A changed folder makes the cache read the new one. */
export function applyOfflineCacheDir(dir: string): void {
  const held = chosenDir();
  const previous = held.dir;
  held.dir = dir;
  if (previous !== undefined && previous !== dir) getDerivativeCache().reset();
}

async function moveCopy(source: string, target: string): Promise<void> {
  try {
    await retryTransient(() => rename(source, target));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    const partial = `${target}.tmp`;
    try {
      await copyFile(source, partial);
      await retryTransient(() => rename(partial, target));
    } catch (failure) {
      await rm(partial, { force: true }).catch(() => {});
      throw failure;
    }
    await rm(source, { force: true });
  }
}

/**
 * Moves every copy to another folder (copy and delete across drives). Temporary files of a stopped conversion are
 * dropped. When one can't be moved, those that were go back, so the copies are never left in two folders.
 */
export async function moveOfflineCopies(from: string, to: string): Promise<number> {
  await mkdir(to, { recursive: true });
  const names = await readdir(/*turbopackIgnore: true*/ from).catch(() => []);
  const moved: string[] = [];
  for (const name of names.filter((entry) => OUR_FILE.test(entry))) {
    const source = join(/*turbopackIgnore: true*/ from, name);
    if (name.includes(".tmp")) {
      await rm(source, { force: true }).catch(() => {});
      continue;
    }
    try {
      await moveCopy(source, join(/*turbopackIgnore: true*/ to, name));
    } catch (error) {
      for (const back of moved) await moveCopy(join(/*turbopackIgnore: true*/ to, back), join(/*turbopackIgnore: true*/ from, back)).catch(() => {});
      getDerivativeCache().reset();
      throw error;
    }
    moved.push(name);
  }
  return moved.length;
}

/** One key per file version and preset, so a changed file or a changed quality makes a new copy. */
export function offlineCopyKey(account: string, relPath: string, version: string, preset: string): string {
  return createHash("sha1").update(`${account}/${relPath}|${version}|${preset}`).digest("hex");
}

export interface CachedCopy {
  key: string;
  /** `pass`: the original file is the copy and nothing was written but a marker. */
  kind: "file" | "pass";
  /** The copy on disk; null for `pass`. */
  path: string | null;
  ext: string;
  contentType: string;
  size: number;
  mtimeMs: number;
}

const copyEntry = (key: string, kind: CachedCopy["kind"], path: string | null, ext: string, size: number, mtimeMs: number): CachedCopy => ({
  key,
  kind,
  path,
  ext,
  contentType: offlineContentType(ext)!,
  size,
  mtimeMs,
});

/** `<key>.<size>.<ext>.<suffix>`: an empty file whose name says everything, so thousands of them load without reading any. */
function passName(key: string, size: number, ext: string): string {
  return `${key}.${size}.${ext}.${ext === "mp4" ? "pass" : "asis"}`;
}

// Releases up to 0.2.1 shipped without sharp's DLLs and marked every picture "send the original" as `.pass`.
const STALE_PICTURE_PASS = /\.(jpeg|png|webp)\.pass$/;

export class DerivativeCache {
  private map = new Map<string, CachedCopy>();
  private loading: Promise<void> | null = null;
  private diskBytes = 0;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly dirOf: () => string = offlineFilesCacheDir) {}

  pathFor(key: string, ext: string): string {
    return join(/*turbopackIgnore: true*/ this.dirOf(), `${key}.${ext}`);
  }

  onChange(listener: () => void): void {
    this.listeners.add(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  load(): Promise<void> {
    if (!this.loading) {
      const scan: Promise<void> = this.scan().then(({ map, bytes }) => {
        // A reset during the scan means these are another folder's files.
        if (this.loading !== scan) return;
        this.map = map;
        this.diskBytes = bytes;
        this.changed();
      });
      this.loading = scan;
    }
    return this.loading;
  }

  /** Forgets what was read, so the next `load` looks at the folder again. */
  reset(): void {
    this.map = new Map();
    this.loading = null;
    this.diskBytes = 0;
    this.changed();
  }

  private async scan(): Promise<{ map: Map<string, CachedCopy>; bytes: number }> {
    const dir = this.dirOf();
    const names = await readdir(/*turbopackIgnore: true*/ dir).catch(() => []);
    const map = new Map<string, CachedCopy>();
    let bytes = 0;
    // A few at a time: thousands of stats at once fill libuv's pool and every page request waits behind them.
    await mapLimit(names.filter((name) => OUR_FILE.test(name)), SCAN_CONCURRENCY, async (name) => {
      const full = join(/*turbopackIgnore: true*/ dir, name);
      const [key, ...rest] = name.split(".") as [string, ...string[]];
      // Leftovers of an interrupted copy (nothing is running yet), the `<hash>.jpg` copies of the first version of
      // offline sync, and stale markers: nothing would ever count or prune them.
      if (name.includes(".tmp") || name.endsWith(".jpg") || STALE_PICTURE_PASS.test(name)) {
        await rm(full, { force: true }).catch(() => {});
        return;
      }
      if (rest.length === 3) {
        const [rawSize, ext, suffix] = rest as [string, string, string];
        const size = Number(rawSize);
        if (suffix === (ext === "mp4" ? "pass" : "asis") && Number.isInteger(size) && size >= 0 && offlineContentType(ext)) {
          map.set(key, copyEntry(key, "pass", null, ext, size, 0));
        }
        return;
      }
      const ext = rest[0]?.toLowerCase();
      if (rest.length !== 1 || !ext || !offlineContentType(ext)) return;
      const info = await stat(full).catch(() => null);
      if (!info?.isFile() || info.size === 0) return;
      map.set(key, copyEntry(key, "file", full, ext, info.size, info.mtimeMs));
      bytes += info.size;
    });
    return { map, bytes };
  }

  get(key: string): CachedCopy | undefined {
    return this.map.get(key);
  }

  /** Bytes the copies take on this PC. Files served as they are cost nothing here. */
  get bytes(): number {
    return this.diskBytes;
  }

  async writeBytes(key: string, ext: string, bytes: Buffer): Promise<CachedCopy> {
    await writeBytesAtomic(this.pathFor(key, ext), bytes);
    return this.recordFile(key, ext);
  }

  /** The file is already at `pathFor(key, ext)`, written by something else. */
  async recordFile(key: string, ext: string): Promise<CachedCopy> {
    const path = this.pathFor(key, ext);
    const info = await stat(path);
    this.diskBytes += info.size;
    return this.put(copyEntry(key, "file", path, ext, info.size, info.mtimeMs));
  }

  /** `persist: false` for an original sent only because no copy could be made now; a restart tries again. */
  async recordPass(key: string, size: number, ext: string, persist = true): Promise<CachedCopy> {
    if (persist) {
      await mkdir(this.dirOf(), { recursive: true });
      await writeFile(join(/*turbopackIgnore: true*/ this.dirOf(), passName(key, size, ext)), "");
    }
    return this.put(copyEntry(key, "pass", null, ext, size, Date.now()));
  }

  private put(entry: CachedCopy): CachedCopy {
    const previous = this.map.get(entry.key);
    if (previous?.kind === "file") this.diskBytes -= previous.size;
    this.map.set(entry.key, entry);
    this.changed();
    return entry;
  }

  private async remove(entry: CachedCopy): Promise<void> {
    if (entry.kind === "file") this.diskBytes -= entry.size;
    this.map.delete(entry.key);
    const target = entry.path ?? join(/*turbopackIgnore: true*/ this.dirOf(), passName(entry.key, entry.size, entry.ext));
    await rm(target, { force: true }).catch(() => {});
    this.changed();
  }

  /** Removes every copy and marker, for Storage's Clear. Answers the bytes freed on disk. */
  async clear(): Promise<number> {
    await this.load();
    const freed = this.diskBytes;
    for (const entry of [...this.map.values()]) await this.remove(entry);
    return freed;
  }

  /**
   * Removes every copy outside `keep`, oldest first, until the copies on disk fit `limitBytes`.
   * What is kept is never touched: the plan already fits the budget.
   */
  async prune(limitBytes: number, keep: ReadonlySet<string>): Promise<void> {
    const loose = [...this.map.values()].filter((entry) => !keep.has(entry.key)).sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of loose) {
      if (entry.kind === "pass" || this.diskBytes > limitBytes) await this.remove(entry);
    }
  }
}

export function getDerivativeCache(): DerivativeCache {
  return globalSingleton("offline.cache", () => new DerivativeCache());
}

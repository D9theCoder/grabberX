import "server-only";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mapLimit } from "@/server/pool";
import { gatherHome } from "@/server/store";

const SCAN_CONCURRENCY = 8;
const CONTENT_TYPES: Record<string, string> = {
  avif: "image/avif",
  webp: "image/webp",
  jpeg: "image/jpeg",
  png: "image/png",
  mp4: "video/mp4",
};

export function offlineContentType(ext: string): string | null {
  return CONTENT_TYPES[ext.toLowerCase()] ?? null;
}

const CACHE_DIR_KEY = Symbol.for("gather.offline.cache-dir");

export function defaultOfflineCacheDir(): string {
  return join(gatherHome(), "offline-files");
}

/** The folder in the settings, or the default when it is empty. */
export function offlineFilesCacheDir(): string {
  const chosen = (globalThis as unknown as Record<symbol, string | undefined>)[CACHE_DIR_KEY];
  return chosen ? chosen : defaultOfflineCacheDir();
}

/**
 * Settings are async and the cache asks for its folder synchronously, so the saved value is mirrored here every time
 * it is read or written. It lives on `globalThis` because Server Actions and the engine can load separate module copies.
 * A changed folder makes the cache read the new one.
 */
export function applyOfflineCacheDir(dir: string): void {
  const store = globalThis as unknown as Record<symbol, string | undefined>;
  const previous = store[CACHE_DIR_KEY];
  if ((previous ?? "") === dir) {
    store[CACHE_DIR_KEY] ??= dir;
    return;
  }
  store[CACHE_DIR_KEY] = dir;
  if (previous !== undefined) getDerivativeCache().reset();
}

/** Moves every copy to another folder (copy and delete across drives). Temporary files of a stopped conversion are dropped. */
export async function moveOfflineCopies(from: string, to: string): Promise<number> {
  await mkdir(to, { recursive: true });
  const names = await readdir(/*turbopackIgnore: true*/ from).catch(() => []);
  let moved = 0;
  for (const name of names) {
    const source = join(/*turbopackIgnore: true*/ from, name);
    if (name.includes(".tmp")) {
      await rm(source, { force: true }).catch(() => {});
      continue;
    }
    const target = join(/*turbopackIgnore: true*/ to, name);
    try {
      await rename(source, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
      const partial = `${target}.tmp`;
      await copyFile(source, partial);
      await rename(partial, target);
      await rm(source, { force: true });
    }
    moved += 1;
  }
  return moved;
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

/** `<key>.<size>.<ext>.<suffix>`: an empty file whose name says everything, so thousands of them load without reading any. */
function passName(key: string, size: number, ext: string): string {
  return `${key}.${size}.${ext}.${ext === "mp4" ? "pass" : "asis"}`;
}

function parsePassName(name: string): { key: string; size: number; ext: string } | null {
  const parts = name.split(".");
  const [key, rawSize, ext, suffix] = parts;
  if (parts.length !== 4 || suffix !== (ext === "mp4" ? "pass" : "asis")) return null;
  const size = Number(rawSize);
  if (!Number.isInteger(size) || size < 0 || offlineContentType(ext!) === null) return null;
  return { key: key!, size, ext: ext! };
}

// Releases up to 0.2.1 shipped without sharp's DLLs and marked every picture "send the original" as `.pass`.
const STALE_PICTURE_PASS = /\.(jpeg|png|webp)\.pass$/;

function parseFileName(name: string): { key: string; ext: string } | null {
  if (name.includes(".tmp")) return null;
  const parts = name.split(".");
  if (parts.length !== 2) return null;
  return offlineContentType(parts[1]!) === null ? null : { key: parts[0]!, ext: parts[1]!.toLowerCase() };
}

export class DerivativeCache {
  private map = new Map<string, CachedCopy>();
  private loading: Promise<void> | null = null;
  private diskBytes = 0;
  revision = 0;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly dirOf: () => string = offlineFilesCacheDir) {}

  dir(): string {
    return this.dirOf();
  }

  pathFor(key: string, ext: string): string {
    return join(/*turbopackIgnore: true*/ this.dir(), `${key}.${ext}`);
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    this.revision += 1;
    for (const listener of this.listeners) listener();
  }

  load(): Promise<void> {
    this.loading ??= this.scan();
    return this.loading;
  }

  /** Forgets what was read, so the next `load` looks at the folder again. For tests and a changed library folder. */
  reset(): void {
    this.map = new Map();
    this.loading = null;
    this.diskBytes = 0;
    this.changed();
  }

  private async scan(): Promise<void> {
    const dir = this.dir();
    const names = await readdir(/*turbopackIgnore: true*/ dir).catch(() => []);
    const map = new Map<string, CachedCopy>();
    let bytes = 0;
    // A few at a time: thousands of stats at once fill libuv's pool and every page request waits behind them.
    await mapLimit(names, SCAN_CONCURRENCY, async (name) => {
      const full = join(/*turbopackIgnore: true*/ dir, name);
      if (name.includes(".tmp")) {
        // Nothing is running yet, so a temporary file is the leftover of an interrupted copy.
        await rm(full, { force: true }).catch(() => {});
        return;
      }
      const pass = parsePassName(name);
      if (pass) {
        map.set(pass.key, { key: pass.key, kind: "pass", path: null, ext: pass.ext, contentType: offlineContentType(pass.ext)!, size: pass.size, mtimeMs: 0 });
        return;
      }
      if (name.endsWith(".jpg") || STALE_PICTURE_PASS.test(name)) {
        // The first version of offline sync made `<hash>.jpg` copies. No plan asks for them now and, with no
        // content type for "jpg", nothing would ever count or prune them, so they would stay on the disk for good.
        await rm(full, { force: true }).catch(() => {});
        return;
      }
      const file = parseFileName(name);
      if (!file) return;
      const info = await stat(full).catch(() => null);
      if (!info?.isFile() || info.size === 0) return;
      map.set(file.key, { key: file.key, kind: "file", path: full, ext: file.ext, contentType: offlineContentType(file.ext)!, size: info.size, mtimeMs: info.mtimeMs });
      bytes += info.size;
    });
    this.map = map;
    this.diskBytes = bytes;
    this.changed();
  }

  get(key: string): CachedCopy | undefined {
    return this.map.get(key);
  }

  /** Bytes the copies take on this PC. Files served as they are cost nothing here. */
  get bytes(): number {
    return this.diskBytes;
  }

  get count(): number {
    return this.map.size;
  }

  keys(): IterableIterator<string> {
    return this.map.keys();
  }

  async writeBytes(key: string, ext: string, bytes: Buffer): Promise<CachedCopy> {
    const target = this.pathFor(key, ext);
    const temp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await this.ensureDir();
    try {
      await writeFile(temp, bytes);
      await rename(temp, target);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {});
      throw error;
    }
    return this.recordFile(key, ext);
  }

  /** The file is already at `pathFor(key, ext)`, written by something else. */
  async recordFile(key: string, ext: string): Promise<CachedCopy> {
    const path = this.pathFor(key, ext);
    const info = await stat(path);
    this.drop(key);
    const entry: CachedCopy = { key, kind: "file", path, ext, contentType: offlineContentType(ext)!, size: info.size, mtimeMs: info.mtimeMs };
    this.map.set(key, entry);
    this.diskBytes += info.size;
    this.changed();
    return entry;
  }

  /** `persist: false` for an original sent only because no copy could be made now; a restart tries again. */
  async recordPass(key: string, size: number, ext: string, persist = true): Promise<CachedCopy> {
    if (persist) {
      await this.ensureDir();
      await writeFile(join(/*turbopackIgnore: true*/ this.dir(), passName(key, size, ext)), "");
    }
    this.drop(key);
    const entry: CachedCopy = { key, kind: "pass", path: null, ext, contentType: offlineContentType(ext)!, size, mtimeMs: Date.now() };
    this.map.set(key, entry);
    this.changed();
    return entry;
  }

  private async ensureDir(): Promise<void> {
    await mkdir(this.dir(), { recursive: true });
  }

  private drop(key: string): void {
    const previous = this.map.get(key);
    if (previous?.kind === "file") this.diskBytes -= previous.size;
    this.map.delete(key);
  }

  async remove(key: string): Promise<void> {
    const entry = this.map.get(key);
    if (!entry) return;
    this.drop(key);
    const target = entry.kind === "file" ? entry.path! : join(/*turbopackIgnore: true*/ this.dir(), passName(key, entry.size, entry.ext));
    await rm(target, { force: true }).catch(() => {});
    this.changed();
  }

  /**
   * Removes every copy outside `keep`, oldest first, until the copies on disk fit `limitBytes`.
   * What is kept is never touched: the plan already fits the budget.
   */
  async prune(limitBytes: number, keep: ReadonlySet<string>): Promise<number> {
    let removed = 0;
    const loose = [...this.map.values()].filter((entry) => !keep.has(entry.key)).sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of loose) {
      if (entry.kind === "file" && this.diskBytes <= limitBytes) continue;
      await this.remove(entry.key);
      removed += 1;
    }
    return removed;
  }

  /** Removes everything. The engine does not call it: copies of another quality or of a switched-off feature leave through `prune`. */
  async clear(): Promise<void> {
    for (const key of [...this.map.keys()]) await this.remove(key);
  }
}

interface CacheHolder {
  cache: DerivativeCache;
}

const CACHE_KEY = Symbol.for("gather.offline.cache");

export function getDerivativeCache(): DerivativeCache {
  const holder = globalThis as unknown as Record<symbol, CacheHolder | undefined>;
  return (holder[CACHE_KEY] ??= { cache: new DerivativeCache() }).cache;
}

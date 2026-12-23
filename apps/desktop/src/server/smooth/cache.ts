import "server-only";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { GB, SMOOTH_ID, smoothCacheSchema } from "@grabberx/shared/lib/smooth-cache";
import type { SmoothCacheSettings } from "@grabberx/shared/lib/smooth-cache";
import { MediaPathError, statMediaFile } from "@/server/media";
import { globalSingleton } from "@/server/singleton";
import { serial } from "@/server/pool";
import { gatherHome, getSettings, readJson, writeAtomic, writeJson } from "@/server/store";

const settingsFile = () => join(gatherHome(), "smooth-cache.json");
export const smoothCacheDir = () => join(gatherHome(), "smooth-cache");

export async function getCacheSettings(): Promise<SmoothCacheSettings> {
  const saved = smoothCacheSchema.safeParse(await readJson(settingsFile()));
  return saved.success ? saved.data : smoothCacheSchema.parse({});
}

/** Saves a change on top of what is saved, one at a time: Motion and Storage each set a part of it. */
export async function saveCacheSettings(change: Partial<SmoothCacheSettings>): Promise<SmoothCacheSettings> {
  const writes = globalSingleton("smooth.cache-settings", serial);
  const parsed = await writes(async () => {
    const next = smoothCacheSchema.parse({ ...(await getCacheSettings()), ...change });
    await writeJson(settingsFile(), next);
    return next;
  });
  await sweepCopies();
  return parsed;
}

/** What a copy's sidecar says about it. */
export interface CopyMeta {
  account: string;
  path: string;
  version: string;
  /** Everything that shapes the picture except the frame rate. */
  base: string;
  fps: number;
  madeWith: string;
  createdAt: number;
  watchedAt: number;
}

export interface Copy extends CopyMeta {
  key: string;
  bytes: number;
}

export function copyKey(base: string, fps: number): string {
  return `${base}-${Math.round(fps * 1000)}`;
}

export function isCopyKey(key: string): boolean {
  return SMOOTH_ID.test(key);
}

export function copyPath(key: string): string {
  return join(smoothCacheDir(), `${key}.mp4`);
}

const metaPath = (key: string) => join(smoothCacheDir(), `${key}.json`);

/** Where a copy is written before it is whole. */
export async function partPath(key: string): Promise<string> {
  await mkdir(smoothCacheDir(), { recursive: true });
  return join(smoothCacheDir(), `${key}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.part`);
}

export async function readCopy(key: string): Promise<Copy | null> {
  const meta = (await readJson(metaPath(key))) as CopyMeta | undefined;
  const info = meta && (await stat(copyPath(key)).catch(() => null));
  return meta && info && info.size > 0 ? { ...meta, key, bytes: info.size } : null;
}

export async function listCopies(): Promise<Copy[]> {
  const names = await readdir(smoothCacheDir()).catch(() => []);
  const keys = names.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).filter(isCopyKey);
  return (await Promise.all(keys.map(readCopy))).filter((copy) => copy !== null);
}

/** `fasterWillDo`: a copy with more frames than asked for, for a frame rate that only follows the screen. */
export async function findCopy(base: string, fps: number, fasterWillDo: boolean): Promise<Copy | null> {
  const exact = await readCopy(copyKey(base, fps));
  if (exact || !fasterWillDo) return exact;
  const faster = (await listCopies()).filter((copy) => copy.base === base && copy.fps >= fps).sort((a, b) => a.fps - b.fps);
  return faster[0] ?? null;
}

const writeMeta = (key: string, meta: CopyMeta) => writeAtomic(metaPath(key), JSON.stringify(meta));

export async function publishCopy(finished: string, key: string, meta: CopyMeta): Promise<void> {
  await rename(finished, copyPath(key));
  await writeMeta(key, meta);
  await sweepCopies();
}

const TOUCH_EVERY_MS = 60_000;

export async function touchCopy(key: string): Promise<void> {
  const copy = await readCopy(key);
  if (!copy || Date.now() - copy.watchedAt < TOUCH_EVERY_MS) return;
  const { key: _key, bytes: _bytes, ...meta } = copy;
  await writeMeta(key, { ...meta, watchedAt: Date.now() });
}

export async function removeCopy(key: string): Promise<void> {
  if (!isCopyKey(key)) return;
  await rm(metaPath(key), { force: true });
  // The player may still have it open; a copy without its sidecar is cleared up by the next sweep.
  await rm(copyPath(key), { force: true }).catch(() => {});
}

export async function clearCopies(): Promise<void> {
  for (const copy of await listCopies()) await removeCopy(copy.key);
}

async function sourceGone(copy: Copy): Promise<boolean> {
  try {
    await statMediaFile(copy.account, copy.path);
    return false;
  } catch (error) {
    return error instanceof MediaPathError && error.status === 404;
  }
}

/** A part file this old belongs to work that no longer runs. */
const STALE_PART_MS = 6 * 60 * 60 * 1000;

/**
 * Removes copies past their time or whose video was deleted, then the longest unwatched ones until the rest fit the
 * limit. The one watched last is kept even if it alone is over the limit, or it could never be played.
 */
export async function sweepCopies(now = Date.now()): Promise<void> {
  const { days, limitGB } = await getCacheSettings();
  const copies = (await listCopies()).sort((a, b) => b.watchedAt - a.watchedAt);
  // With the library's drive away every video looks deleted, and some copies take hours to make again.
  const library = await stat((await getSettings()).mediaRoot).catch(() => null);
  let total = 0;
  for (const [index, copy] of copies.entries()) {
    const expired = days > 0 && now - copy.watchedAt > days * 86_400_000;
    if (expired || (library && (await sourceGone(copy))) || (index > 0 && total + copy.bytes > limitGB * GB)) await removeCopy(copy.key);
    else total += copy.bytes;
  }
  const dir = smoothCacheDir();
  for (const name of await readdir(dir).catch(() => [])) {
    const leftover = name.endsWith(".part") || (name.endsWith(".mp4") && !(await stat(metaPath(name.slice(0, -4))).catch(() => null)));
    if (!leftover) continue;
    const info = await stat(join(dir, name)).catch(() => null);
    if (info && now - info.mtimeMs > STALE_PART_MS) await rm(join(dir, name), { force: true }).catch(() => {});
  }
}

const SWEEP_EVERY_MS = 60 * 60 * 1000;

/** Expired copies go within the hour, whether or not anything else is happening. */
export function startCacheSweeper(): void {
  globalSingleton("smooth.sweep", () => {
    const sweep = () => void sweepCopies().catch((error: unknown) => console.error("grabberX: could not tidy the smoothed videos.", error));
    const timer = setInterval(sweep, SWEEP_EVERY_MS);
    timer.unref();
    sweep();
    return timer;
  });
}

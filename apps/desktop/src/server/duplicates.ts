import "server-only";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { fileIdOf } from "@grabberx/shared/gallery/sections";
import { dhashOf, findDuplicates, sharedSizes, VIDEO_MOMENTS, videosToCompare } from "@grabberx/shared/lib/duplicates";
import type { DuplicateScan, Fingerprinted } from "@grabberx/shared/lib/duplicates";
export type { DuplicateScan } from "@grabberx/shared/lib/duplicates";
import { completeAccountMeta, listAccountMedia } from "@/server/gallery-media";
import { listAccounts } from "@/server/library";
import { runFfmpeg } from "@/server/offline/ffmpeg";
import { findFfmpeg } from "@/server/video-poster";
import { parseRelativePath, resolveMediaPath, statAll } from "@/server/media";
import { resolveAccountDir } from "@/server/paths";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, getSettings, readJson, writeAtomic } from "@/server/store";
import { loadSharp } from "@/server/thumbs";

/**
 * The duplicate finder: one scan at a time, in the background, with its progress and last result kept for the page
 * to ask about. Fingerprints are kept in `fingerprints.json` in the state folder by file and version, so a second
 * scan only reads what is new or changed.
 */

/** Moves on when fingerprints are made another way, so those of before are made again. */
const CACHE_VERSION = 2;

interface Cached {
  n: number;
  /** `size-mtime`, the file's version. */
  v: string;
  sha1?: string;
  dhash?: string;
  /** "" for a video whose pictures couldn't be read. */
  moments?: string;
}

const WORKERS = 4;
const SAVE_EVERY = 500;
const READ_BYTES = 1024 * 1024;
const MOMENTS_TIMEOUT_MS = 60_000;

/** `versions`: the size and date each listed file had when it was compared. */
const shared = () => globalSingleton("duplicates", () => ({ scan: { state: "idle" } as DuplicateScan, versions: new Map<string, string>() }));
const cacheFile = () => join(gatherHome(), "fingerprints.json");

export function duplicateScan(): DuplicateScan {
  return shared().scan;
}

const versionOf = ({ size, mtimeMs }: { size: number; mtimeMs: number }) => `${size.toString(16)}-${Math.floor(mtimeMs).toString(16)}`;

/**
 * The scan as it is now, for a page. A result can be hours old, so files that were deleted or changed since are taken
 * out first: the file to keep may be one of them, and deleting "the others" would then delete the last copy.
 */
export async function currentDuplicates(): Promise<DuplicateScan> {
  const { scan, versions } = shared();
  if (scan.state !== "done" || scan.groups.length === 0) return scan;
  const { mediaRoot } = await getSettings();
  const listed = scan.groups.flatMap((group) => group.files);
  const infos = await statAll(listed.map((file) => join(resolveAccountDir(mediaRoot, file.account), ...parseRelativePath(file.path))));
  const gone = listed.filter((file, index) => {
    const info = infos[index];
    return !info || versionOf(info) !== versions.get(file.id);
  });
  if (gone.length > 0) forgetDuplicates(new Set(gone.map((file) => file.id)));
  return shared().scan;
}

async function readCache(): Promise<Map<string, Cached>> {
  const raw = await readJson(cacheFile());
  const cache = new Map<string, Cached>();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return cache;
  for (const [id, value] of Object.entries(raw)) {
    if (typeof value !== "object" || value === null || typeof (value as Cached).v !== "string") continue;
    const { n, v, sha1, dhash, moments } = value as Cached;
    // Before version 2 a large file was hashed only in part, and an animation by its first frame.
    const size = Number.parseInt(v, 16);
    if (n !== CACHE_VERSION && (size > 512 * 1024 * 1024 || /\.(gif|webp)$/i.test(id))) continue;
    cache.set(id, { n: CACHE_VERSION, v, ...(typeof sha1 === "string" ? { sha1 } : {}), ...(typeof dhash === "string" ? { dhash } : {}), ...(typeof moments === "string" ? { moments } : {}) });
  }
  return cache;
}

function writeCache(cache: Map<string, Cached>): Promise<void> {
  return writeAtomic(cacheFile(), JSON.stringify(Object.fromEntries(cache)));
}

async function sha1Of(path: string): Promise<string> {
  const hash = createHash("sha1");
  for await (const chunk of createReadStream(path, { highWaterMark: READ_BYTES })) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function dhashFile(path: string): Promise<string | undefined> {
  const sharp = await loadSharp();
  if (!sharp) return undefined;
  try {
    // Two animations can start on the same frame, so they only match as exact copies.
    if (((await sharp(path, { failOn: "none" }).metadata()).pages ?? 1) > 1) return undefined;
    const { data } = await sharp(path, { failOn: "none" })
      .rotate()
      .greyscale()
      .resize(9, 8, { fit: "fill", kernel: "cubic" })
      .raw()
      .toBuffer({ resolveWithObject: true });
    return dhashOf(data);
  } catch {
    // A picture the decoder can't read has no fingerprint; an exact copy of it is still found by its hash.
    return undefined;
  }
}

/** The pictures of a video at `VIDEO_MOMENTS`, as one dHash after another. Null when ffmpeg can't read them all. */
async function momentsOf(ffmpeg: string, path: string, duration: number): Promise<string | null> {
  const inputs = VIDEO_MOMENTS.flatMap((part) => ["-ss", (duration * part).toFixed(3), "-i", path]);
  const each = VIDEO_MOMENTS.map((_, index) => `[${index}:v:0]trim=end_frame=1,setpts=PTS-STARTPTS,scale=9:8:flags=area,setsar=1,format=gray[p${index}]`);
  const graph = `${each.join(";")};${VIDEO_MOMENTS.map((_, index) => `[p${index}]`).join("")}concat=n=${VIDEO_MOMENTS.length}:v=1:a=0[out]`;
  const pixels: Buffer[] = [];
  const args = ["-hide_banner", "-loglevel", "error", "-nostdin", ...inputs, "-filter_complex", graph, "-map", "[out]", "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"];
  const run = await runFfmpeg(ffmpeg, args, { timeoutMs: MOMENTS_TIMEOUT_MS, onStdout: (chunk) => pixels.push(chunk) });
  const all = Buffer.concat(pixels);
  if (!run.ok || all.length !== VIDEO_MOMENTS.length * 72) return null;
  return VIDEO_MOMENTS.map((_, index) => dhashOf(all.subarray(index * 72, (index + 1) * 72))).join("");
}

async function runPool<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(WORKERS, items.length) }, async () => {
      while (next < items.length) await work(items[next++]!);
    }),
  );
}

/** Starts a scan unless one is running. Answers the scan as it is now. */
export function startDuplicateScan(): DuplicateScan {
  const state = shared();
  if (state.scan.state === "running") return state.scan;
  state.scan = { state: "running", done: 0, total: 0, startedAt: Date.now() };
  void scan().then(
    (result) => {
      state.scan = result;
    },
    (error: unknown) => {
      console.error("grabberX: the duplicate scan failed.", error);
      state.scan = { state: "failed", error: "Looking for duplicates didn't work. Try again." };
    },
  );
  return state.scan;
}

/** Takes files that were just deleted out of the last result, so the page doesn't show them again. */
export function forgetDuplicates(ids: ReadonlySet<string>): void {
  const state = shared();
  if (state.scan.state !== "done") return;
  const groups = state.scan.groups
    .map((group) => {
      const files = group.files.filter((file) => !ids.has(file.id));
      return { ...group, files, spare: files.slice(1).reduce((sum, file) => sum + file.size, 0) };
    })
    .filter((group) => group.files.length > 1);
  state.scan = { ...state.scan, groups };
}

async function scan(): Promise<DuplicateScan> {
  const progress = shared();
  const { mediaRoot } = await getSettings();
  const cache = await readCache();
  const files: (Fingerprinted & { full: string; v: string })[] = [];
  for (const account of await listAccounts()) {
    // An account renamed or deleted while the scan runs is left out, never the end of the scan.
    const listed = await listAccountMedia(account.folder)
      .then(async (items) => ({ items, accountDir: (await resolveMediaPath(mediaRoot, account.folder, "")).accountDir }))
      .catch(() => null);
    if (!listed) continue;
    const { accountDir } = listed;
    const local = listed.items.filter((item) => !item.remote);
    if (local.length === 0) continue;
    // Sizes come from the per-folder index, so this reads no picture that was indexed before.
    const meta = await completeAccountMeta(account.folder, local).catch(() => ({ dimensions: {} as Record<string, [number, number]>, durations: {} as Record<string, number> }));
    for (const item of local) {
      const [width, height] = meta.dimensions[item.path] ?? [];
      const duration = item.kind === "video" ? meta.durations[item.path] : undefined;
      files.push({
        id: fileIdOf(account.folder, item.path),
        account: account.folder,
        path: item.path,
        kind: item.kind,
        size: item.size,
        addedAt: item.addedAt,
        ...(width && height ? { width, height } : {}),
        ...(duration ? { duration } : {}),
        full: join(accountDir, ...parseRelativePath(item.path)),
        v: versionOf(item),
      });
    }
  }

  const sizes = sharedSizes(files);
  const ffmpeg = await findFfmpeg();
  const clips = ffmpeg ? videosToCompare(files.filter((file) => file.kind === "video")) : new Set<(typeof files)[number]>();
  const work = files.filter((file) => {
    const cached = cache.get(file.id);
    const fresh = cached?.v === file.v ? cached : undefined;
    if (fresh?.sha1) file.sha1 = fresh.sha1;
    if (fresh?.dhash) file.dhash = fresh.dhash;
    if (fresh?.moments) file.moments = fresh.moments;
    const needsSha = sizes.has(file.size) && !file.sha1;
    const needsHash = file.kind === "image" && fresh?.dhash === undefined;
    return needsSha || needsHash || (clips.has(file) && fresh?.moments === undefined);
  });
  if (progress.scan.state === "running") progress.scan = { ...progress.scan, total: work.length };

  let done = 0;
  await runPool(work, async (file) => {
    const entry: Cached = { n: CACHE_VERSION, v: file.v, ...(cache.get(file.id)?.v === file.v ? cache.get(file.id) : {}) };
    try {
      if (sizes.has(file.size) && !file.sha1) file.sha1 = entry.sha1 = await sha1Of(file.full);
      if (file.kind === "image" && !file.dhash) {
        const dhash = await dhashFile(file.full);
        // "" marks a picture that couldn't be read, so the next scan doesn't try it again until it changes.
        entry.dhash = dhash ?? "";
        if (dhash) file.dhash = dhash;
      }
      if (ffmpeg && clips.has(file) && entry.moments === undefined) {
        entry.moments = (await momentsOf(ffmpeg, file.full, file.duration!)) ?? "";
        if (entry.moments) file.moments = entry.moments;
      }
      cache.set(file.id, entry);
    } catch {
      // A file that went away or is locked is left out of this scan.
    }
    done++;
    if (progress.scan.state === "running") progress.scan = { ...progress.scan, done };
    if (done % SAVE_EVERY === 0) await writeCache(cache).catch(() => {});
  });

  // Only files still in the library are kept, so the cache never outgrows it.
  const present = new Set(files.map((file) => file.id));
  for (const id of cache.keys()) if (!present.has(id)) cache.delete(id);
  await writeCache(cache).catch((error: unknown) => console.warn("grabberX: could not save fingerprints.", error));

  progress.versions = new Map(files.map((file) => [file.id, file.v]));
  const groups = findDuplicates(files.map(({ full: _full, v: _v, ...file }) => file));
  return { state: "done", groups, files: files.length, finishedAt: Date.now() };
}

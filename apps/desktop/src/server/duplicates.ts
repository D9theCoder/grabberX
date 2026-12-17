import "server-only";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { fileIdOf } from "@grabberx/shared/gallery/sections";
import { dhashOf, findDuplicates, sharedSizes } from "@grabberx/shared/lib/duplicates";
import type { DuplicateScan, Fingerprinted } from "@grabberx/shared/lib/duplicates";
export type { DuplicateScan } from "@grabberx/shared/lib/duplicates";
import { completeAccountMeta, listAccountMedia } from "@/server/gallery-media";
import { listAccounts } from "@/server/library";
import { parseRelativePath, resolveMediaPath } from "@/server/media";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, getSettings, readJson, writeAtomic } from "@/server/store";
import { loadSharp } from "@/server/thumbs";

/**
 * The duplicate finder: one scan at a time, in the background, with its progress and last result kept for the page
 * to ask about. Fingerprints are kept in `fingerprints.json` in the state folder by file and version, so a second
 * scan only reads what is new or changed.
 */

interface Cached {
  /** `size-mtime`, the file's version. */
  v: string;
  sha1?: string;
  dhash?: string;
}

const WORKERS = 4;
/** Files of the same size are hashed only up to this; larger ones compare by size and their first and last megabytes. */
const FULL_HASH_MAX = 512 * 1024 * 1024;
const PART = 1024 * 1024;
const SAVE_EVERY = 500;

const shared = () => globalSingleton("duplicates", () => ({ scan: { state: "idle" } as DuplicateScan }));
const cacheFile = () => join(gatherHome(), "fingerprints.json");

export function duplicateScan(): DuplicateScan {
  return shared().scan;
}

async function readCache(): Promise<Map<string, Cached>> {
  const raw = await readJson(cacheFile());
  const cache = new Map<string, Cached>();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return cache;
  for (const [id, value] of Object.entries(raw)) {
    if (typeof value !== "object" || value === null || typeof (value as Cached).v !== "string") continue;
    const { v, sha1, dhash } = value as Cached;
    cache.set(id, { v, ...(typeof sha1 === "string" ? { sha1 } : {}), ...(typeof dhash === "string" ? { dhash } : {}) });
  }
  return cache;
}

function writeCache(cache: Map<string, Cached>): Promise<void> {
  return writeAtomic(cacheFile(), JSON.stringify(Object.fromEntries(cache)));
}

/** SHA-1 of the whole file, or for a very large one of its size, first and last megabytes. */
function sha1Of(path: string, size: number): Promise<string> {
  const hash = createHash("sha1");
  const parts = size <= FULL_HASH_MAX ? [{ start: 0, end: size - 1 }] : [{ start: 0, end: PART - 1 }, { start: size - PART, end: size - 1 }];
  if (size > FULL_HASH_MAX) hash.update(`partial:${size}`);
  return parts
    .reduce(
      (chain, part) =>
        chain.then(
          () =>
            new Promise<void>((resolve, reject) => {
              createReadStream(path, part).on("data", (chunk) => hash.update(chunk)).on("end", resolve).on("error", reject);
            }),
        ),
      Promise.resolve(),
    )
    .then(() => hash.digest("hex"));
}

async function dhashFile(path: string): Promise<string | undefined> {
  const sharp = await loadSharp();
  if (!sharp) return undefined;
  try {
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
    const meta = await completeAccountMeta(account.folder, local).catch(() => ({ dimensions: {} as Record<string, [number, number]>, durations: {} }));
    for (const item of local) {
      const [width, height] = meta.dimensions[item.path] ?? [];
      files.push({
        id: fileIdOf(account.folder, item.path),
        account: account.folder,
        path: item.path,
        kind: item.kind,
        size: item.size,
        addedAt: item.addedAt,
        ...(width && height ? { width, height } : {}),
        full: join(accountDir, ...parseRelativePath(item.path)),
        v: `${item.size.toString(16)}-${Math.floor(item.mtimeMs).toString(16)}`,
      });
    }
  }

  const sizes = sharedSizes(files);
  const work = files.filter((file) => {
    const cached = cache.get(file.id);
    const fresh = cached?.v === file.v ? cached : undefined;
    if (fresh?.sha1) file.sha1 = fresh.sha1;
    if (fresh?.dhash) file.dhash = fresh.dhash;
    const needsSha = sizes.has(file.size) && !file.sha1;
    const needsHash = file.kind === "image" && fresh?.dhash === undefined;
    return needsSha || needsHash;
  });
  if (progress.scan.state === "running") progress.scan = { ...progress.scan, total: work.length };

  let done = 0;
  await runPool(work, async (file) => {
    const entry: Cached = { v: file.v, ...(cache.get(file.id)?.v === file.v ? cache.get(file.id) : {}) };
    try {
      if (sizes.has(file.size) && !file.sha1) file.sha1 = entry.sha1 = await sha1Of(file.full, file.size);
      if (file.kind === "image" && !file.dhash) {
        const dhash = await dhashFile(file.full);
        // "" marks a picture that couldn't be read, so the next scan doesn't try it again until it changes.
        entry.dhash = dhash ?? "";
        if (dhash) file.dhash = dhash;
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

  const groups = findDuplicates(files.map(({ full: _full, v: _v, ...file }) => file));
  return { state: "done", groups, files: files.length, finishedAt: Date.now() };
}

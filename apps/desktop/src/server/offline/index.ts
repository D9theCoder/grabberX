import "server-only";
import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { effectiveAccountRule, isAccountIncluded, offlineFileId, selectAccountFiles } from "@grabberx/shared/lib/offline";
import type {
  OfflineIndexAccount,
  OfflineIndexFile,
  OfflineIndexResponse,
  OfflineSettings,
} from "@grabberx/shared/lib/offline";
import { postInfoOf } from "@grabberx/shared/lib/post-info";
import { enrichLibraryEntry, folderKey, groupRunsByFolder } from "@/lib/update-spec";
import { isSettled } from "@/server/fs-stamp";
import { peekAccountMarks } from "@/server/gallery-state";
import { listAccounts } from "@/server/library";
import { completeVideoDurations, mediaIndexVersion } from "@/server/media-index";
import { getOfflineSettings } from "@/server/offline/settings";
import { forgetSizes } from "@/server/media-tree";
import { isMediaName, walkMedia } from "@/server/offline/walk";
import type { MediaDir } from "@/server/offline/walk";
import { resolveAccountDir } from "@/server/paths";
import { mapLimit, remember } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, getSettings, listRuns } from "@/server/store";
import { folderChanges } from "@/server/warm-signal";

const ACCOUNT_SCAN_CONCURRENCY = 4;
/** Only stats and folder listings, so many more accounts at a time than a full scan. */
const SIGNATURE_CONCURRENCY = 16;
const SNAPSHOT_HISTORY_LIMIT = 8;

interface OfflineIndexSnapshot {
  signature: string;
  version: string;
  generatedAt: string;
  accounts: OfflineIndexAccount[];
  files: OfflineIndexFile[];
  byId: Map<string, OfflineIndexFile>;
}

function createState() {
  const state = {
    current: null as OfflineIndexSnapshot | null,
    history: new Map<string, OfflineIndexSnapshot>(),
    /** What reading the disk found. Sizes and lengths are looked up each time, as they arrive after the files do. */
    rawAccounts: new Map<string, { dirSig: string; folders: MediaDir[] }>(),
    subfolders: new Map<string, { mtimeMs: number; names: string[] }>(),
    generation: 0,
  };
  folderChanges.on("changed", (dir: string) => {
    state.generation += 1;
    state.current = null;
    // Only the account a run wrote into: reading every other one again stats the whole library.
    state.rawAccounts.delete(dir);
    state.subfolders.clear();
  });
  return state;
}

const cacheState = () => globalSingleton("offline.index", createState);

/** A file here is not the one that was listed. Overwritten in place it leaves its folder's time alone, so look again. */
export async function relistAccount(dir: string): Promise<void> {
  await forgetSizes(dir);
  const state = cacheState();
  state.generation += 1;
  state.current = null;
  state.rawAccounts.delete(dir);
}

async function mtimeMsOrZero(path: string): Promise<number> {
  const info = await stat(path).catch(() => null);
  return info ? Math.floor(info.mtimeMs) : 0;
}

/** A folder gains or loses a subfolder only by changing its own mtime, so its files need not be listed again. */
async function subfoldersOf(dir: string, mtimeMs: number): Promise<string[]> {
  const { subfolders } = cacheState();
  const hit = subfolders.get(dir);
  if (hit && hit.mtimeMs === mtimeMs) return hit.names;
  const readAt = Date.now();
  const entries = await readdir(/*turbopackIgnore: true*/ dir, { withFileTypes: true }).catch(() => []);
  const names = entries
    .filter((entry) => entry.isDirectory() && isMediaName(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (isSettled(mtimeMs, readAt)) subfolders.set(dir, { mtimeMs, names });
  else subfolders.delete(dir);
  return names;
}

async function directoryMtimeSignature(dir: string, depth = 0): Promise<string> {
  const info = await stat(dir).catch(() => null);
  const own = String(info ? Math.floor(info.mtimeMs) : 0);
  if (!info || depth >= 2) return own;
  const children = await Promise.all(
    (await subfoldersOf(dir, info.mtimeMs)).map(
      async (name) => `${name}:(${await directoryMtimeSignature(join(/*turbopackIgnore: true*/ dir, name), depth + 1)})`,
    ),
  );
  return [own, ...children].join(",");
}

const fileFingerprint = (file: OfflineIndexFile) => `${file.v}|${file.width ?? ""}|${file.height ?? ""}|${file.duration ?? ""}`;

async function accountFiles(account: string, dir: string, dirSig: string): Promise<OfflineIndexFile[]> {
  const { rawAccounts } = cacheState();
  let cached = rawAccounts.get(dir);
  if (!cached || cached.dirSig !== dirSig) {
    cached = { dirSig, folders: await walkMedia(dir) };
    rawAccounts.set(dir, cached);
  }
  const files: OfflineIndexFile[] = [];
  for (const { relFolder, dir: folder, files: media } of cached.folders) {
    // Reuse `.gather/index/` and fill any missing video durations via fast header reads (no ffmpeg, no image opens).
    const meta = await completeVideoDurations(folder, media);
    for (const file of media) {
      const mtime = Math.floor(file.mtimeMs);
      const dims = meta.dimensions[file.name];
      const duration = meta.durations[file.name];
      files.push({
        id: offlineFileId(account, relFolder, file.name),
        account,
        folder: relFolder,
        filename: file.name,
        kind: file.kind,
        size: file.size,
        mtime,
        v: `${file.size.toString(16)}-${mtime.toString(16)}`,
        ...(dims ? { width: dims[0], height: dims[1] } : {}),
        ...(duration !== undefined ? { duration } : {}),
      });
    }
  }
  return files;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The settings that decide which files the index lists. Quality and the phone's budget shape the plan, not the index,
 * but an account's rule is kept whole: the few parts of it that only shape the plan rarely change. A selection by days
 * moves on with the date, so the day is part of it then.
 */
function selectionKey(settings: OfflineSettings): string {
  const rules = settings.accountRules;
  const byDays = settings.selection === "days" || Object.values(rules).some((rule) => rule.selection === "days");
  return JSON.stringify([
    settings.accounts,
    settings.includeImages,
    settings.includeVideos,
    settings.selection,
    settings.newestCount,
    settings.newestDays,
    rules,
    byDays ? Math.floor(Date.now() / DAY_MS) : 0,
  ]);
}

function computeVersion(accounts: OfflineIndexAccount[], files: OfflineIndexFile[], settings: OfflineSettings): string {
  const hash = createHash("sha256");
  hash.update(`v3|${selectionKey(settings)}|`);
  for (const account of accounts) {
    hash.update(`A:${account.folder}:${account.layout}:${account.lastRunAt ?? ""}\n`);
    hash.update(`M:${account.site ?? ""}:${(account.favorites ?? []).join(",")}\n`);
  }
  for (const file of files) hash.update(`F:${file.id}:${fileFingerprint(file)}\n`);
  return hash.digest("hex").slice(0, 24);
}

export async function getOfflineIndexSnapshot(offlineSettings: OfflineSettings): Promise<OfflineIndexSnapshot> {
  const state = cacheState();
  const { mediaRoot } = await getSettings();
  const included = (await listAccounts()).filter((entry) => !entry.remote && isAccountIncluded(offlineSettings, entry.folder));

  // Lightweight signature check: directory mtimes plus the settings that pick the files.
  const signed = await mapLimit(included, SIGNATURE_CONCURRENCY, async (entry) => {
    try {
      const dir = resolveAccountDir(mediaRoot, entry.folder);
      return { entry, dir, dirSig: await directoryMtimeSignature(dir) };
    } catch {
      return null; // not an account folder
    }
  });
  const found = signed.filter((item) => item !== null);
  const signature = [
    state.generation,
    mediaIndexVersion(),
    mediaRoot,
    selectionKey(offlineSettings),
    await mtimeMsOrZero(mediaRoot),
    // Favorites live here.
    await mtimeMsOrZero(join(gatherHome(), "gallery.json")),
    ...found.map(({ entry, dirSig }) => `${entry.folder}=${entry.lastRunAt ?? ""}|${dirSig}`),
  ].join("\n");
  if (state.current?.signature === signature) return state.current;

  // Listings come from the memory cache when warm; bounded concurrency when cold.
  const listed = await mapLimit(found, ACCOUNT_SCAN_CONCURRENCY, ({ entry, dir, dirSig }) => accountFiles(entry.folder, dir, dirSig));
  const runs = groupRunsByFolder(await listRuns(Number.MAX_SAFE_INTEGER).catch(() => []));
  const accounts: OfflineIndexAccount[] = [];
  const files: OfflineIndexFile[] = [];
  for (const [index, { entry }] of found.entries()) {
    const marks = await peekAccountMarks(entry.folder);
    const site = enrichLibraryEntry(entry, runs.get(folderKey(entry.folder)) ?? []).site ?? marks.site;
    const rule = effectiveAccountRule(offlineSettings, entry.folder);
    const dateOf = (file: OfflineIndexFile) => postInfoOf(file.filename, site)?.date?.getTime() ?? file.mtime;
    const kept = selectAccountFiles(listed[index]!, rule, dateOf, Date.now());
    for (const file of kept) files.push(file);
    accounts.push({
      ...(site ? { site } : {}),
      ...(marks.favorites.length > 0 ? { favorites: marks.favorites } : {}),
      folder: entry.folder,
      layout: entry.layout,
      ...(entry.lastRunAt ? { lastRunAt: entry.lastRunAt } : {}),
      imageCount: kept.filter((file) => file.kind === "image").length,
      videoCount: kept.filter((file) => file.kind === "video").length,
      totalBytes: kept.reduce((sum, file) => sum + file.size, 0),
    });
  }

  const version = computeVersion(accounts, files, offlineSettings);
  const byId = new Map(files.map((file) => [file.id, file]));
  state.current = { signature, version, generatedAt: new Date().toISOString(), accounts, files, byId };
  remember(state.history, version, state.current, SNAPSHOT_HISTORY_LIMIT);
  return state.current;
}

/** Checks whether `(account, relPath)` is included in the active selection (handles `newest` and `days`). */
export async function isFileInOfflineSelection(account: string, relPath: string, settings: OfflineSettings): Promise<boolean> {
  if (!isAccountIncluded(settings, account)) return false;
  if (effectiveAccountRule(settings, account).selection === "all") return true;
  const { byId } = await getOfflineIndexSnapshot(settings);
  const target = `${account}/${relPath}`;
  if (byId.has(target)) return true;
  const lower = target.toLowerCase();
  return [...byId.keys()].some((id) => id.toLowerCase() === lower);
}

function normalizeEtag(header: string | undefined | null): string | null {
  const unweak = header?.trim().replace(/^W\/\s*/, "");
  return unweak?.replace(/^"|"$/g, "") || null;
}

interface BuildOfflineIndexOptions {
  ifNoneMatch?: string | null;
  since?: string | null;
}

type OfflineIndexResult =
  | { notModified: true; etag: string; version: string }
  | { notModified: false; etag: string; payload: OfflineIndexResponse };

export async function buildOfflineIndex(options: BuildOfflineIndexOptions = {}): Promise<OfflineIndexResult> {
  const offlineSettings = await getOfflineSettings();
  // The phones' library is listed whether or not offline copies are made: that switch only stops the copies (the plan
  // is empty then), never browsing, Google Drive or smooth-motion caching on the phone.
  const snapshot = await getOfflineIndexSnapshot(offlineSettings);
  const { version } = snapshot;
  const etag = `"${version}"`;
  if (normalizeEtag(options.ifNoneMatch) === version) return { notModified: true, etag, version };

  const payload: OfflineIndexResponse = {
    ok: true,
    /** Whether offline copies are made. A PC before 1.1.41 listed nothing when this was false. */
    enabled: offlineSettings.enabled,
    version,
    generatedAt: snapshot.generatedAt,
    incremental: false,
    accounts: snapshot.accounts,
    files: snapshot.files,
    totalFiles: snapshot.files.length,
  };
  const since = options.since?.trim();
  const previous = since ? cacheState().history.get(since) : undefined;
  if (previous) {
    payload.incremental = true;
    payload.files = snapshot.files.filter((file) => {
      const old = previous.byId.get(file.id);
      return !old || fileFingerprint(old) !== fileFingerprint(file);
    });
    payload.removed = [...previous.byId.keys()].filter((id) => !snapshot.byId.has(id));
  }
  return { notModified: false, etag, payload };
}

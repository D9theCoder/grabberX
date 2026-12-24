import "server-only";
import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { offlineFileId, offlineRelPath } from "@grabberx/shared/lib/offline";
import type {
  OfflineIndexAccount,
  OfflineIndexFile,
  OfflineIndexResponse,
} from "@grabberx/shared/lib/offline";
import { isSinglesFolder } from "@grabberx/shared/lib/singles";
import { enrichLibraryEntry, folderKey, groupRunsByFolder } from "@/lib/update-spec";
import { usernameOf } from "@/server/album-names";
import { settleFolderSources } from "@/server/folder-site";
import { isSettled } from "@/server/fs-stamp";
import { peekAccountMarks } from "@/server/gallery-state";
import { listAccounts } from "@/server/library";
import { completeVideoDurations, mediaIndexVersion } from "@/server/media-index";
import { forgetSizes } from "@/server/media-tree";
import { isMediaName, walkMedia } from "@/server/offline/walk";
import type { MediaDir } from "@/server/offline/walk";
import { resolveAccountDir } from "@/server/paths";
import { mapLimit, remember } from "@/server/pool";
import { singlesWebsites } from "@/server/singles-list";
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

function computeVersion(accounts: OfflineIndexAccount[], files: OfflineIndexFile[]): string {
  const hash = createHash("sha256");
  hash.update("v4|");
  for (const account of accounts) {
    hash.update(`A:${account.folder}:${account.layout}:${account.lastRunAt ?? ""}\n`);
    if (account.account !== undefined) hash.update(`N:${account.account}\n`);
    hash.update(`M:${account.site ?? ""}:${(account.favorites ?? []).join(",")}\n`);
    if (account.websites) hash.update(`W:${JSON.stringify(account.websites)}\n`);
  }
  for (const file of files) hash.update(`F:${file.id}:${fileFingerprint(file)}\n`);
  return hash.digest("hex").slice(0, 24);
}

/** Where each file in Singles came from. None for a folder of that name that is an account's of its own. */
async function websitesIn(folder: string, files: readonly OfflineIndexFile[]): Promise<Record<string, string> | undefined> {
  if (!isSinglesFolder(folder)) return undefined;
  const known = await singlesWebsites();
  const here = files.flatMap((file) => {
    const path = offlineRelPath(file.folder, file.filename);
    const website = known[path];
    return website === undefined ? [] : [[path, website] as const];
  });
  return here.length > 0 ? Object.fromEntries(here) : undefined;
}

export async function getOfflineIndexSnapshot(): Promise<OfflineIndexSnapshot> {
  const state = cacheState();
  const { mediaRoot } = await getSettings();
  const local = (await listAccounts()).filter((entry) => !entry.remote);

  // Lightweight signature check: directory mtimes.
  const signed = await mapLimit(local, SIGNATURE_CONCURRENCY, async (entry) => {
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
    await mtimeMsOrZero(mediaRoot),
    // Favorites live here.
    await mtimeMsOrZero(join(gatherHome(), "gallery.json")),
    await mtimeMsOrZero(join(gatherHome(), "singles.json")),
    ...found.map(({ entry, dirSig }) => `${entry.folder}=${entry.lastRunAt ?? ""}|${dirSig}`),
  ].join("\n");
  if (state.current?.signature === signature) return state.current;

  // Listings come from the memory cache when warm; bounded concurrency when cold.
  const listed = await mapLimit(found, ACCOUNT_SCAN_CONCURRENCY, ({ entry, dir, dirSig }) => accountFiles(entry.folder, dir, dirSig));
  const all = await listRuns(Number.MAX_SAFE_INTEGER).catch(() => []);
  const runs = groupRunsByFolder(all);
  const sources = await settleFolderSources(mediaRoot, found.map(({ entry }) => entry.folder), all, { save: false });
  const accounts: OfflineIndexAccount[] = [];
  const files: OfflineIndexFile[] = [];
  for (const [index, { entry }] of found.entries()) {
    const marks = await peekAccountMarks(entry.folder);
    const site = marks.source?.site ?? enrichLibraryEntry(entry, runs.get(folderKey(entry.folder)) ?? []).site ?? marks.site;
    const username = usernameOf(sources.get(folderKey(entry.folder)), site);
    const media = listed[index]!;
    for (const file of media) files.push(file);
    const websites = await websitesIn(entry.folder, media);
    accounts.push({
      ...(site ? { site } : {}),
      ...(username !== undefined ? { account: username } : {}),
      ...(marks.favorites.length > 0 ? { favorites: marks.favorites } : {}),
      ...(websites ? { websites } : {}),
      folder: entry.folder,
      layout: entry.layout,
      ...(entry.lastRunAt ? { lastRunAt: entry.lastRunAt } : {}),
      imageCount: media.filter((file) => file.kind === "image").length,
      videoCount: media.filter((file) => file.kind === "video").length,
      totalBytes: media.reduce((sum, file) => sum + file.size, 0),
    });
  }

  const version = computeVersion(accounts, files);
  const byId = new Map(files.map((file) => [file.id, file]));
  state.current = { signature, version, generatedAt: new Date().toISOString(), accounts, files, byId };
  remember(state.history, version, state.current, SNAPSHOT_HISTORY_LIMIT);
  return state.current;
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
  | { notModified: false; etag: string; version: string; payload: OfflineIndexResponse };

export async function buildOfflineIndex(options: BuildOfflineIndexOptions = {}): Promise<OfflineIndexResult> {
  const snapshot = await getOfflineIndexSnapshot();
  const { version } = snapshot;
  const etag = `"${version}"`;
  if (normalizeEtag(options.ifNoneMatch) === version) return { notModified: true, etag, version };

  const payload: OfflineIndexResponse = {
    ok: true,
    /** Automatic offline copies, which are gone. A phone app from before that shows them as turned off. */
    enabled: false,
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
  return { notModified: false, etag, version, payload };
}

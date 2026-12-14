import "server-only";
import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import type { MediaFile } from "@grabberx/shared/lib/media-types";
import { compareOfflineNewestFirst, isAccountIncluded, isKindIncluded, offlineFileId } from "@grabberx/shared/lib/offline";
import type {
  OfflineIndexAccount,
  OfflineIndexFile,
  OfflineIndexResponse,
  OfflineSettings,
} from "@grabberx/shared/lib/offline";
import { compareNames } from "@grabberx/shared/lib/post-info";
import { enrichLibraryEntry, folderKey, groupRunsByFolder } from "@/lib/update-spec";
import { isSettled } from "@/server/fs-stamp";
import { peekAccountMarks } from "@/server/gallery-state";
import { listAccounts } from "@/server/library";
import { knownMeta } from "@/server/media-index";
import { getOfflineSettings } from "@/server/offline/settings";
import { isDeviceName, resolveAccountDir } from "@/server/paths";
import { mapLimit } from "@/server/pool";
import { gatherHome, getSettings, listRuns } from "@/server/store";
import { folderChanges } from "@/server/warm-signal";

const STAT_BATCH = 64;
const ACCOUNT_SCAN_CONCURRENCY = 4;
/** Only stats and folder listings, so many more accounts at a time than a full scan. */
const SIGNATURE_CONCURRENCY = 16;
const SNAPSHOT_HISTORY_LIMIT = 8;
const FORBIDDEN_SEGMENT_CHARS = /[\\/:*?"<>|%\x00-\x1f\x7f]/;

interface RawAccountFile {
  id: string;
  account: string;
  folder: string;
  filename: string;
  kind: "image" | "video";
  size: number;
  mtime: number;
  v: string;
  width?: number;
  height?: number;
  duration?: number;
}

interface RawFolder {
  relFolder: string;
  dir: string;
  /** Newest first. */
  files: MediaFile[];
}

/** What reading the disk found. Sizes and lengths are looked up each time, as they arrive after the files do. */
interface RawAccountCacheEntry {
  dirSig: string;
  folders: RawFolder[];
}

export interface OfflineIndexSnapshot {
  signature: string;
  version: string;
  generatedAt: string;
  accounts: OfflineIndexAccount[];
  files: OfflineIndexFile[];
  byId: Map<string, { fingerprint: string; file: OfflineIndexFile }>;
}

interface OfflineIndexCacheState {
  current: OfflineIndexSnapshot | null;
  history: Map<string, OfflineIndexSnapshot>;
  rawAccounts: Map<string, RawAccountCacheEntry>;
  subfolders: Map<string, { mtimeMs: number; names: string[] }>;
  generation: number;
  subscribed: boolean;
}

const INDEX_CACHE_KEY = Symbol.for("gather.offline.index");

function cacheState(): OfflineIndexCacheState {
  const holder = globalThis as unknown as Record<symbol, OfflineIndexCacheState | undefined>;
  const state = (holder[INDEX_CACHE_KEY] ??= {
    current: null,
    history: new Map(),
    rawAccounts: new Map(),
    subfolders: new Map(),
    generation: 0,
    subscribed: false,
  });
  // Upgrade existing globalThis cache object cleanly across Next dev hot reloads.
  state.rawAccounts ??= new Map();
  state.subfolders ??= new Map();
  if (!state.subscribed) {
    state.subscribed = true;
    folderChanges.on("changed", (dir: string) => {
      state.generation += 1;
      state.current = null;
      // Only the account a run wrote into: reading every other one again stats the whole library.
      state.rawAccounts.delete(dir);
      state.subfolders.clear();
    });
  }
  return state;
}

function isValidSegment(segment: string): boolean {
  if (segment.length === 0 || segment.length > 255) return false;
  if (FORBIDDEN_SEGMENT_CHARS.test(segment)) return false;
  if (segment === "." || segment === ".." || segment.startsWith(".")) return false;
  if (segment.endsWith(".") || segment.endsWith(" ")) return false;
  return !isDeviceName(segment);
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
    .filter((entry) => entry.isDirectory() && isValidSegment(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (isSettled(mtimeMs, readAt)) subfolders.set(dir, { mtimeMs, names });
  else subfolders.delete(dir);
  return names;
}

async function directoryMtimeSignature(dir: string, depth = 0): Promise<string[]> {
  const info = await stat(dir).catch(() => null);
  const own = String(info ? Math.floor(info.mtimeMs) : 0);
  if (!info || depth >= 2) return [own];
  const children = await Promise.all(
    (await subfoldersOf(dir, info.mtimeMs)).map(async (name) => {
      const parts = await directoryMtimeSignature(join(/*turbopackIgnore: true*/ dir, name), depth + 1);
      return `${name}:${parts.join(",")}`;
    }),
  );
  return [own, ...children];
}

function fileFingerprint(file: OfflineIndexFile): string {
  return `${file.v}|${file.width ?? ""}|${file.height ?? ""}|${file.duration ?? ""}`;
}

async function walkRawFolderFiles(baseDir: string, relFolder: string, out: RawFolder[]): Promise<void> {
  const dir = relFolder ? join(/*turbopackIgnore: true*/ baseDir, ...relFolder.split("/")) : baseDir;
  const entries = await readdir(/*turbopackIgnore: true*/ dir, { withFileTypes: true }).catch(() => []);
  const subdirs: string[] = [];
  const candidates: { name: string; kind: "image" | "video" }[] = [];

  for (const entry of entries) {
    if (!isValidSegment(entry.name)) continue;
    if (entry.isDirectory()) {
      subdirs.push(entry.name);
      continue;
    }
    if (!entry.isFile()) continue;
    const kind = mediaKindOf(entry.name);
    if (kind) {
      candidates.push({ name: entry.name, kind });
    }
  }

  subdirs.sort(compareNames);

  const mediaFiles: MediaFile[] = [];
  for (let i = 0; i < candidates.length; i += STAT_BATCH) {
    const batch = candidates.slice(i, i + STAT_BATCH);
    const stats = await Promise.all(
      batch.map((item) => stat(join(/*turbopackIgnore: true*/ dir, item.name)).catch(() => null)),
    );
    batch.forEach((item, idx) => {
      const info = stats[idx];
      if (info?.isFile()) {
        mediaFiles.push({ name: item.name, size: info.size, mtimeMs: info.mtimeMs, kind: item.kind });
      }
    });
  }

  if (mediaFiles.length > 0) {
    mediaFiles.sort((a, b) => compareNames(b.name, a.name));
    out.push({ relFolder, dir, files: mediaFiles });
  }

  for (const sub of subdirs) {
    await walkRawFolderFiles(baseDir, relFolder ? `${relFolder}/${sub}` : sub, out);
  }
}

async function describeFiles(account: string, folders: readonly RawFolder[]): Promise<RawAccountFile[]> {
  const out: RawAccountFile[] = [];
  for (const { relFolder, dir, files } of folders) {
    // Reuse the existing `.gather/index/` metadata cache without opening any media file.
    const meta = await knownMeta(dir, files);
    for (const file of files) {
      const mtime = Math.floor(file.mtimeMs);
      const dims = meta.dimensions[file.name];
      const duration = meta.durations[file.name];
      out.push({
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
  return out;
}

async function getRawAccountFiles(
  account: string,
  dir: string,
  dirSig: string,
): Promise<RawAccountFile[]> {
  const state = cacheState();
  let cached = state.rawAccounts.get(dir);
  if (!cached || cached.dirSig !== dirSig) {
    const folders: RawFolder[] = [];
    await walkRawFolderFiles(dir, "", folders);
    cached = { dirSig, folders };
    state.rawAccounts.set(dir, cached);
  }
  return describeFiles(account, cached.folders);
}

/** The settings that decide which files the index lists. Quality and the phone's budget shape the plan, not the index. */
function selectionKey(settings: OfflineSettings): string {
  return JSON.stringify([settings.accounts, settings.includeImages, settings.includeVideos, settings.selection, settings.newestCount]);
}

function computeVersion(accounts: OfflineIndexAccount[], files: OfflineIndexFile[], settings: OfflineSettings): string {
  const hash = createHash("sha256");
  hash.update(`v3|${selectionKey(settings)}|`);
  for (const account of accounts) {
    hash.update(`A:${account.folder}:${account.layout}:${account.lastRunAt ?? ""}\n`);
    hash.update(`M:${account.site ?? ""}:${(account.favorites ?? []).join(",")}\n`);
  }
  for (const file of files) {
    hash.update(`F:${file.id}:${fileFingerprint(file)}\n`);
  }
  return hash.digest("hex").slice(0, 24);
}

export async function getOfflineIndexSnapshot(offlineSettings: OfflineSettings): Promise<OfflineIndexSnapshot> {
  const state = cacheState();
  const appSettings = await getSettings();
  const allAccounts = await listAccounts();
  const included = allAccounts.filter((entry) => !entry.remote && isAccountIncluded(offlineSettings, entry.folder));

  // Lightweight signature check: directory mtimes plus the settings that pick the files.
  const sigParts: string[] = [
    String(state.generation),
    appSettings.mediaRoot,
    selectionKey(offlineSettings),
    String(await mtimeMsOrZero(appSettings.mediaRoot)),
    // Favorites live here.
    String(await mtimeMsOrZero(join(gatherHome(), "gallery.json"))),
  ];
  const signed = await mapLimit(included, SIGNATURE_CONCURRENCY, async (entry) => {
    try {
      const dir = resolveAccountDir(appSettings.mediaRoot, entry.folder);
      return { entry, dir, dirSig: (await directoryMtimeSignature(dir)).join(";") };
    } catch {
      return null; // not an account folder
    }
  });
  const resolvedDirs = signed.filter((item) => item !== null);
  for (const { entry, dirSig } of resolvedDirs) sigParts.push(`${entry.folder}=${entry.lastRunAt ?? ""}|${dirSig}`);
  const signature = sigParts.join("\n");
  if (state.current && state.current.signature === signature) {
    return state.current;
  }

  // Load raw per-account listings (from mtime-keyed memory cache when warm; bounded concurrency when cold).
  const rawPerAccount: RawAccountFile[][] = new Array(resolvedDirs.length);
  let cursor = 0;
  async function scanWorker(): Promise<void> {
    while (true) {
      const idx = cursor++;
      if (idx >= resolvedDirs.length) return;
      const item = resolvedDirs[idx]!;
      rawPerAccount[idx] = await getRawAccountFiles(item.entry.folder, item.dir, item.dirSig);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(ACCOUNT_SCAN_CONCURRENCY, Math.max(1, resolvedDirs.length)) }, () => scanWorker()),
  );

  const accounts: OfflineIndexAccount[] = [];
  const files: OfflineIndexFile[] = [];

  const runs = groupRunsByFolder(await listRuns(Number.MAX_SAFE_INTEGER).catch(() => []));
  for (let i = 0; i < resolvedDirs.length; i += 1) {
    const { entry } = resolvedDirs[i]!;
    const marks = await peekAccountMarks(entry.folder);
    const site = enrichLibraryEntry(entry, runs.get(folderKey(entry.folder)) ?? []).site ?? marks.site;
    const rawFiles = rawPerAccount[i] ?? [];
    const matchingKind = rawFiles.filter((f) => isKindIncluded(offlineSettings, f.kind));
    const keptRaw =
      offlineSettings.selection === "newest"
        ? [...matchingKind].sort(compareOfflineNewestFirst).slice(0, offlineSettings.newestCount)
        : matchingKind;

    let images = 0;
    let videos = 0;
    let bytes = 0;
    for (const raw of keptRaw) {
      files.push({ ...raw });
      if (raw.kind === "image") images += 1;
      else videos += 1;
      bytes += raw.size;
    }

    accounts.push({
      ...(site ? { site } : {}),
      ...(marks.favorites.length > 0 ? { favorites: marks.favorites } : {}),
      folder: entry.folder,
      layout: entry.layout,
      ...(entry.lastRunAt ? { lastRunAt: entry.lastRunAt } : {}),
      imageCount: images,
      videoCount: videos,
      totalBytes: bytes,
    });
  }

  const version = computeVersion(accounts, files, offlineSettings);
  const byId = new Map<string, { fingerprint: string; file: OfflineIndexFile }>();
  for (const file of files) {
    byId.set(file.id, { fingerprint: fileFingerprint(file), file });
  }

  const snapshot: OfflineIndexSnapshot = {
    signature,
    version,
    generatedAt: new Date().toISOString(),
    accounts,
    files,
    byId,
  };

  state.current = snapshot;
  state.history.delete(version);
  state.history.set(version, snapshot);
  while (state.history.size > SNAPSHOT_HISTORY_LIMIT) {
    const oldest = state.history.keys().next().value;
    if (oldest !== undefined) state.history.delete(oldest);
  }

  return snapshot;
}

/** Checks whether `(account, relPath)` is included in the active selection (handles `selection: "newest"`). */
export async function isFileInOfflineSelection(
  account: string,
  relPath: string,
  settings: OfflineSettings,
): Promise<boolean> {
  if (!isAccountIncluded(settings, account)) return false;
  if (settings.selection === "all") return true;
  const snapshot = await getOfflineIndexSnapshot(settings);
  const targetId = `${account}/${relPath}`;
  if (snapshot.byId.has(targetId)) return true;
  const lowerTarget = targetId.toLowerCase();
  for (const id of snapshot.byId.keys()) {
    if (id.toLowerCase() === lowerTarget) return true;
  }
  return false;
}

export function normalizeEtag(header: string | undefined | null): string | null {
  if (!header) return null;
  const trimmed = header.trim();
  const unweak = trimmed.startsWith("W/") ? trimmed.slice(2).trim() : trimmed;
  return unweak.replace(/^"|"$/g, "") || null;
}

export interface BuildOfflineIndexOptions {
  ifNoneMatch?: string | null;
  since?: string | null;
}

export type OfflineIndexResult =
  | { notModified: true; etag: string; version: string }
  | { notModified: false; etag: string; payload: OfflineIndexResponse };

export async function buildOfflineIndex(options: BuildOfflineIndexOptions = {}): Promise<OfflineIndexResult> {
  const offlineSettings = await getOfflineSettings();
  const match = normalizeEtag(options.ifNoneMatch);

  if (!offlineSettings.enabled) {
    const version = "disabled";
    const etag = `"${version}"`;
    if (match === version) {
      return { notModified: true, etag, version };
    }
    return {
      notModified: false,
      etag,
      payload: {
        ok: true,
        enabled: false,
        version,
        generatedAt: new Date().toISOString(),
        incremental: false,
        accounts: [],
        files: [],
        totalFiles: 0,
      },
    };
  }

  const snapshot = await getOfflineIndexSnapshot(offlineSettings);
  const etag = `"${snapshot.version}"`;

  if (match === snapshot.version) {
    return { notModified: true, etag, version: snapshot.version };
  }

  const since = options.since?.trim() || null;
  if (since && since === snapshot.version) {
    return {
      notModified: false,
      etag,
      payload: {
        ok: true,
        enabled: true,
        version: snapshot.version,
        generatedAt: snapshot.generatedAt,
        incremental: true,
        accounts: snapshot.accounts,
        files: [],
        removed: [],
        totalFiles: snapshot.files.length,
      },
    };
  }

  const previous = since ? cacheState().history.get(since) : undefined;
  if (previous) {
    const changed: OfflineIndexFile[] = [];
    for (const [id, entry] of snapshot.byId) {
      const old = previous.byId.get(id);
      if (!old || old.fingerprint !== entry.fingerprint) {
        changed.push(entry.file);
      }
    }
    const removed: string[] = [];
    for (const id of previous.byId.keys()) {
      if (!snapshot.byId.has(id)) removed.push(id);
    }
    return {
      notModified: false,
      etag,
      payload: {
        ok: true,
        enabled: true,
        version: snapshot.version,
        generatedAt: snapshot.generatedAt,
        incremental: true,
        accounts: snapshot.accounts,
        files: changed,
        removed,
        totalFiles: snapshot.files.length,
      },
    };
  }

  return {
    notModified: false,
    etag,
    payload: {
      ok: true,
      enabled: true,
      version: snapshot.version,
      generatedAt: snapshot.generatedAt,
      incremental: false,
      accounts: snapshot.accounts,
      files: snapshot.files,
      totalFiles: snapshot.files.length,
    },
  };
}

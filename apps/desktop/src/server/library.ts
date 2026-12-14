import "server-only";
import { readdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import type {
  AccountHint,
  AccountStats,
  DetectedLayout,
  Layout,
  LibraryEntry,
  SiteId,
} from "@grabberx/shared/lib/spec";
import { folderNameFor, validateAccount } from "@grabberx/shared/lib/sites";
import { resolveLayout } from "@/lib/update-spec";
import { renameAccountState } from "@/server/gallery-state";
import { listDriveAccounts, renameDriveAccountCatalog } from "@/server/drive/catalog";
import { getDriveEngine } from "@/server/drive/engine";
import { isDriveEnabled, renameDriveAccountSetting } from "@/server/drive/settings";
import { isSettled } from "@/server/fs-stamp";
import { invalidateMediaPathCache } from "@/server/media";
import { invalidateMediaIndex } from "@/server/media-index";
import { isReserved, isValidFolderName, resolveAccountDir } from "@/server/paths";
import { mapLimit } from "@/server/pool";
import { runQueue } from "@/server/run-queue";
import { getSettings, listRuns, renameFolderInRuns, saveSettings } from "@/server/store";
import { folderChanges } from "@/server/warm-signal";

const STATS_CACHE_MAX = 64;
const STAT_BATCH = 64;
/** While a run writes into an account its folders change every second; recount at most this often. */
const ACTIVE_RECOUNT_MS = 15_000;
const YEAR_FOLDER = /^\d{4}$/;
const MONTH_FOLDER = /^\d{4}-(0[1-9]|1[0-2])$/;

const FOLDER_NAME_MESSAGE =
  "Folder names can use letters, numbers, dots, dashes and underscores, up to 64 characters.";

interface StatsCacheEntry {
  signature: string;
  stats: AccountStats;
  at: number;
}

const statsCache = new Map<string, StatsCacheEntry>();

async function isDirectory(path: string): Promise<boolean> {
  const info = await stat(path).catch(() => null);
  return info?.isDirectory() ?? false;
}

async function mtimeMsOrZero(path: string): Promise<number> {
  const info = await stat(path).catch(() => null);
  return info?.mtimeMs ?? 0;
}

/** Only media files make a folder flat: a stray sidecar or `desktop.ini` says nothing about where files go. */
async function detectLayout(dir: string): Promise<DetectedLayout> {
  if (await isDirectory(join(dir, "Image"))) {
    const entries = await readdir(join(dir, "Image"), { withFileTypes: true }).catch(() => []);
    const hasYear = entries.some((entry) => entry.isDirectory() && YEAR_FOLDER.test(entry.name));
    return hasYear ? "byTypeYear" : "byType";
  }
  if (await isDirectory(join(dir, "Video"))) return "byType";
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  if (entries.some((entry) => entry.isDirectory() && MONTH_FOLDER.test(entry.name))) return "byMonth";
  const loose = entries.some(
    (entry) => entry.isFile() && (IMAGE_EXTENSION.test(entry.name) || VIDEO_EXTENSION.test(entry.name)),
  );
  return loose ? "flat" : "unknown";
}

const IMAGE_EXTENSION = /\.(jpe?g|png|webp|gif)$/i;
const VIDEO_EXTENSION = /\.(mp4|webm|mov|m4v)$/i;

export async function resolveFolderLayout(folder: string): Promise<Layout> {
  const settings = await getSettings();
  // Every record: history retention can be larger than listRuns' default window.
  const runs = await listRuns(Number.MAX_SAFE_INTEGER);
  const detected = await detectLayout(resolveAccountDir(settings.mediaRoot, folder));
  return resolveLayout(folder, runs, detected === "unknown" ? null : { kind: detected });
}

/**
 * The one counting rule for every layout. Counting by extension keeps `.json` sidecars (`--write-metadata`)
 * and `.part` leftovers out, so a by-type account and a flat account with the same media report the same
 * numbers.
 */
async function walkByExtension(dir: string): Promise<AccountStats> {
  const totals: AccountStats = { images: 0, videos: 0, bytes: 0 };
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const media: { path: string; image: boolean }[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await walkByExtension(full);
      totals.images += nested.images;
      totals.videos += nested.videos;
      totals.bytes += nested.bytes;
      continue;
    }
    const isImage = IMAGE_EXTENSION.test(entry.name);
    if (entry.isFile() && (isImage || VIDEO_EXTENSION.test(entry.name))) media.push({ path: full, image: isImage });
  }
  // Stats in batches: one at a time took seconds on a big account, while the run itself kept the disk busy.
  for (let index = 0; index < media.length; index += STAT_BATCH) {
    const batch = media.slice(index, index + STAT_BATCH);
    const infos = await Promise.all(batch.map((item) => stat(item.path).catch(() => null)));
    batch.forEach((item, position) => {
      const info = infos[position];
      if (!info) return;
      if (item.image) totals.images += 1;
      else totals.videos += 1;
      totals.bytes += info.size;
    });
  }
  return totals;
}

/** A new file only bumps the mtime of the folder that holds it, so year subfolders must be part of the key. */
async function subfolderMtimes(dir: string): Promise<number[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return Promise.all(
    entries.filter((entry) => entry.isDirectory()).map((entry) => mtimeMsOrZero(join(dir, entry.name))),
  );
}

async function accountStats(folder: string, dir: string): Promise<AccountStats> {
  const signature = (
    await Promise.all([
      mtimeMsOrZero(dir),
      subfolderMtimes(dir),
      subfolderMtimes(join(dir, "Image")),
      subfolderMtimes(join(dir, "Video")),
    ])
  )
    .flat()
    .join(":");
  const cached = statsCache.get(folder);
  if (cached && cached.signature === signature) return cached.stats;
  if (cached && Date.now() - cached.at < ACTIVE_RECOUNT_MS && runQueue.findActive(folder)) return cached.stats;

  const stats = await walkByExtension(dir);
  if (statsCache.size >= STATS_CACHE_MAX) {
    const oldest = statsCache.keys().next().value;
    if (oldest !== undefined) statsCache.delete(oldest);
  }
  statsCache.set(folder, { signature, stats, at: Date.now() });
  return stats;
}

interface AccountListCache {
  root: { path: string; mtimeMs: number; names: string[] } | null;
  /** Keyed by account folder path. Working out a layout lists `Image/`, which can hold thousands of files. */
  layouts: Map<string, { mtimeMs: number; imageMtimeMs: number; layout: DetectedLayout }>;
  subscribed: boolean;
}

const ACCOUNT_LIST = Symbol.for("gather.library.accounts");
const LAYOUTS_CACHE_MAX = 512;

function forgetAccountList(): void {
  const holder = globalThis as unknown as Record<symbol, AccountListCache | undefined>;
  const cache = holder[ACCOUNT_LIST];
  if (cache) {
    cache.root = null;
    cache.layouts.clear();
  }
  invalidateMediaPathCache();
}

function accountList(): AccountListCache {
  const holder = globalThis as unknown as Record<symbol, AccountListCache | undefined>;
  const cache = (holder[ACCOUNT_LIST] ??= { root: null, layouts: new Map(), subscribed: false });
  if (!cache.subscribed) {
    cache.subscribed = true;
    folderChanges.on("changed", forgetAccountList);
  }
  return cache;
}

/** The folders in the media root, listed again only when something is added to it or removed. */
async function accountFolderNames(mediaRoot: string): Promise<string[]> {
  const cache = accountList();
  const mtimeMs = await mtimeMsOrZero(mediaRoot);
  if (cache.root?.path === mediaRoot && cache.root.mtimeMs === mtimeMs) return cache.root.names;
  const readAt = Date.now();
  const entries = await readdir(mediaRoot, { withFileTypes: true }).catch(() => []);
  const names = entries.filter((entry) => entry.isDirectory() && !isReserved(entry.name)).map((entry) => entry.name);
  cache.root = mtimeMs > 0 && isSettled(mtimeMs, readAt) ? { path: mediaRoot, mtimeMs, names } : null;
  return names;
}

async function layoutOf(dir: string): Promise<DetectedLayout> {
  const { layouts } = accountList();
  const [mtimeMs, imageMtimeMs] = await Promise.all([mtimeMsOrZero(dir), mtimeMsOrZero(join(dir, "Image"))]);
  const hit = layouts.get(dir);
  if (hit && hit.mtimeMs === mtimeMs && hit.imageMtimeMs === imageMtimeMs) return hit.layout;
  const readAt = Date.now();
  const layout = await detectLayout(dir);
  if (isSettled(Math.max(mtimeMs, imageMtimeMs), readAt)) {
    if (layouts.size >= LAYOUTS_CACHE_MAX) {
      const oldest = layouts.keys().next().value;
      if (oldest !== undefined) layouts.delete(oldest);
    }
    layouts.set(dir, { mtimeMs, imageMtimeMs, layout });
  } else layouts.delete(dir);
  return layout;
}

export async function listAccounts(): Promise<LibraryEntry[]> {
  const settings = await getSettings();
  const names = await accountFolderNames(settings.mediaRoot);
  const found = await mapLimit(names, 16, async (name): Promise<LibraryEntry | null> => {
    const dir = join(settings.mediaRoot, name);
    const archive = await stat(join(dir, "archive.sqlite3")).catch(() => null);
    if (!archive?.isFile()) return null;
    return { folder: name, lastRunAt: archive.mtime.toISOString(), layout: await layoutOf(dir) };
  });
  const accounts = found.filter((account): account is LibraryEntry => account !== null);
  if (await isDriveEnabled()) {
    const existing = new Set(accounts.map((account) => account.folder.toLowerCase()));
    const remoteAccounts = await listDriveAccounts();
    for (const remote of remoteAccounts) {
      if (isReserved(remote.account) || !isValidFolderName(remote.account)) continue;
      if (existing.has(remote.account.toLowerCase())) continue;
      accounts.push({
        folder: remote.account,
        ...(remote.lastSyncedAt > 0 ? { lastRunAt: new Date(remote.lastSyncedAt).toISOString() } : {}),
        layout: "unknown",
        remote: true,
      });
    }
  }
  accounts.sort((a, b) => (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0));
  return accounts;
}

export async function getAccountStats(folder: string): Promise<AccountStats> {
  const settings = await getSettings();
  const dir = resolveAccountDir(settings.mediaRoot, folder);
  return accountStats(folder, dir);
}

export function forgetAccountStats(): void {
  statsCache.clear();
  forgetAccountList();
}

/** Drops an account's cached totals, e.g. after the gallery deletes a file. */
export function invalidateAccountStats(folder: string): void {
  statsCache.delete(folder);
  forgetAccountList();
}

/** Windows refuses a rename while something holds the folder open (Explorer, an indexer); usually transient. */
const RENAME_BACKOFF_MS = [0, 150, 450];

async function renameWithRetry(from: string, to: string): Promise<void> {
  let lastError: unknown = new Error("rename never ran");
  for (const delay of RENAME_BACKOFF_MS) {
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    try {
      await rename(from, to);
      return;
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code !== "EPERM" && code !== "EBUSY") throw error;
    }
  }
  throw lastError;
}

/**
 * Renames an account folder inside the media root. A same-drive rename is instant even for
 * gigabytes, and the archive ledger is path-independent, so a moved account never re-downloads.
 * Throws messages meant to be shown to the user as-is.
 */
export async function moveAccountFolder(from: string, to: string): Promise<void> {
  const source = from.trim();
  const target = to.trim();
  if (source === target) {
    throw new Error(`"${target}" is already this folder's name. Type a different name.`);
  }
  if (!isValidFolderName(source) || isReserved(source)) {
    throw new Error(`"${source}" isn't a folder in the library.`);
  }
  if (!isValidFolderName(target)) throw new Error(FOLDER_NAME_MESSAGE);
  if (isReserved(target)) {
    throw new Error(`"${target}" is used by the app itself. Choose a different folder name.`);
  }

  const settings = await getSettings();
  const sourceDir = resolveAccountDir(settings.mediaRoot, source);
  const targetDir = resolveAccountDir(settings.mediaRoot, target);

  // A run writing into either name would strand its files, or reopen the old archive, on one side
  // of the move. A run caught between its enqueue claim and its queue registration could still slip
  // past this check; that window is a single request, not worth a cross-module lock yet.
  for (const folder of [source, target]) {
    if (runQueue.findActive(folder)) {
      throw new Error(
        `An update for ${folder} is queued or running. Wait for it to finish, then move again.`,
      );
    }
  }

  if (!(await isDirectory(sourceDir))) {
    throw new Error(`"${source}" isn't a folder in the library anymore. Refresh and try again.`);
  }

  // A case-only rename would trip the existence check on Windows, where asking for the target
  // finds the source. The file system treats it as a rename regardless.
  const caseOnly = source.toLowerCase() === target.toLowerCase();
  if (!caseOnly && (await isDirectory(targetDir))) {
    throw new Error(`"${target}" already exists. Choose a different folder name.`);
  }

  try {
    await renameWithRetry(sourceDir, targetDir);
  } catch (error) {
    console.error(`grabberX: could not move ${source} to ${target}.`, error);
    throw new Error(`"${source}" couldn't be moved. Close anything using the folder and try again.`);
  } finally {
    // Both keys, in case an earlier folder held cached stats under the target's name.
    statsCache.delete(source);
    statsCache.delete(target);
    forgetAccountList();
    invalidateMediaIndex(sourceDir);
    invalidateMediaIndex(targetDir);
  }

  // Keep pause state and run history attached to the moved folder so automatic updates stay paused
  // and non-X / renamed accounts keep their site, handle, and Up-to-date status.
  const sourceKey = source.toLowerCase();
  if (settings.pausedAccounts.some((name) => name.toLowerCase() === sourceKey)) {
    const updatedPaused = settings.pausedAccounts.map((name) =>
      name.toLowerCase() === sourceKey ? target : name,
    );
    await saveSettings({ pausedAccounts: updatedPaused }).catch((error: unknown) => {
      console.warn("grabberX: could not update paused accounts after moving a folder.", error);
    });
  }
  await renameFolderInRuns(source, target).catch((error: unknown) => {
    console.warn("grabberX: could not update run history after moving a folder.", error);
  });
  await renameAccountState(source, target).catch((error: unknown) => {
    console.warn("grabberX: could not move favorites after moving a folder.", error);
  });
  if (await isDriveEnabled()) {
    const wasSelected = await renameDriveAccountSetting(source, target).catch((error: unknown) => {
      console.warn("grabberX: could not update Google Drive settings after moving a folder.", error);
      return false;
    });
    await renameDriveAccountCatalog(source, target, { trackRemoteRename: wasSelected }).catch((error: unknown) => {
      console.warn("grabberX: could not update Google Drive catalog after moving a folder.", error);
    });
    getDriveEngine().renameAccountStatus(source, target);
  }
}

interface FolderState {
  exists: boolean;
  lastRunAt?: string;
}

async function inspectFolder(dir: string): Promise<FolderState> {
  if (!(await isDirectory(dir))) return { exists: false };
  const archive = await stat(join(dir, "archive.sqlite3")).catch(() => null);
  if (archive?.isFile()) {
    return { exists: true, lastRunAt: archive.mtime.toISOString() };
  }
  if (await isDirectory(join(dir, "Image"))) return { exists: true };
  if (await isDirectory(join(dir, "Video"))) return { exists: true };
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const hasFiles = entries.some(
    (entry) => entry.isFile() && !entry.name.startsWith("archive.sqlite3"),
  );
  return { exists: hasFiles };
}

export async function getAccountHint(input: {
  site: SiteId;
  account: string;
  folder?: string;
}): Promise<AccountHint> {
  const account = input.account.trim();
  if (account === "") return { kind: "empty" };

  const validated = validateAccount(input.site, account);
  if (!validated.ok) return { kind: "invalid", message: validated.message };

  const override = input.folder?.trim();
  if (override && !isValidFolderName(override)) {
    return { kind: "invalid", message: FOLDER_NAME_MESSAGE };
  }
  const folder = override || folderNameFor({ site: input.site, account: validated.account });

  if (isReserved(folder)) return { kind: "reserved", folder };

  const settings = await getSettings();
  let dir: string;
  try {
    dir = resolveAccountDir(settings.mediaRoot, folder);
  } catch {
    return { kind: "new", folder, resolvedLayout: { kind: "byType" } };
  }

  const active = runQueue.findActive(folder);
  if (active) return { kind: "active", runId: active.id, resolvedLayout: await resolveFolderLayout(folder) };

  const state = await inspectFolder(dir);
  // A folder that is gone may still have history, and a new run follows it.
  if (!state.exists) return { kind: "new", folder, resolvedLayout: await resolveFolderLayout(folder) };

  const stats = await accountStats(folder, dir);
  return {
    kind: "exists",
    folder,
    files: stats.images + stats.videos,
    bytes: stats.bytes,
    ...(state.lastRunAt ? { lastRunAt: state.lastRunAt } : {}),
    layout: await detectLayout(dir),
    resolvedLayout: await resolveFolderLayout(folder),
  };
}

import "server-only";
import { readdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import { folderNameFor, validateAccount } from "@grabberx/shared/lib/sites";
import { newTikTokSpec } from "@grabberx/shared/lib/tiktok";
import type { AccountHint, AccountStats, DetectedLayout, Layout, LibraryEntry, SiteId } from "@grabberx/shared/lib/spec";
import { resolveLayout } from "@/lib/update-spec";
import { listDriveAccountFiles, listDriveAccounts, renameDriveAccountCatalog } from "@/server/drive/catalog";
import { getDriveEngine } from "@/server/drive/engine";
import { removeFromDriveSoon } from "@/server/drive/removals";
import { isDriveEnabled, renameDriveAccountSetting } from "@/server/drive/settings";
import { resolveDownloadFolder } from "@/server/folder-site";
import { retryTransient } from "@/server/fs-retry";
import { isSettled } from "@/server/fs-stamp";
import { renameAccountState } from "@/server/gallery-state";
import { invalidateMediaPathCache } from "@/server/media";
import { renameCaptions } from "@/server/caption-index";
import { renameCheckResult } from "@/server/update-check-store";
import { renameInCheckHistory } from "@/server/update-priority";
import { flushMediaIndex, invalidateMediaIndex, moveMediaIndex } from "@/server/media-index";
import { forgetTree, moveTree, readTree } from "@/server/media-tree";
import type { Tree } from "@/server/media-tree";
import { openInput } from "@/server/open-link";
import { isReserved, isValidFolderName, resolveAccountDir, resolveOddFolder } from "@/server/paths";
import { mapLimit, remember } from "@/server/pool";
import { runQueue } from "@/server/run-queue";
import { globalSingleton } from "@/server/singleton";
import { renameCopies } from "@/server/smooth/cache";
import { getSettings, listRuns, renameFolderInRuns, updatePausedAccounts } from "@/server/store";
import { folderChanges } from "@/server/warm-signal";

const STATS_CACHE_MAX = 64;
const LAYOUTS_CACHE_MAX = 512;
/** While a run writes into an account its folders change every second; recount at most this often. */
const ACTIVE_RECOUNT_MS = 15_000;
const YEAR_FOLDER = /^\d{4}$/;
const MONTH_FOLDER = /^\d{4}-(0[1-9]|1[0-2])$/;

const FOLDER_NAME_MESSAGE = "Folder names can use letters, numbers, dots, dashes and underscores, up to 64 characters.";

const statsCache = new Map<string, { tree: Tree; stats: AccountStats; at: number }>();

const isDirectory = async (path: string) => (await stat(path).catch(() => null))?.isDirectory() ?? false;
const mtimeMsOrZero = async (path: string) => (await stat(path).catch(() => null))?.mtimeMs ?? 0;
const entriesOf = (dir: string) => readdir(dir, { withFileTypes: true }).catch(() => []);
const archiveOf = async (dir: string) => {
  const info = await stat(join(dir, "archive.sqlite3")).catch(() => null);
  return info?.isFile() ? info : null;
};

/** Only media files make a folder flat: a stray sidecar or `desktop.ini` says nothing about where files go. */
async function detectLayout(dir: string): Promise<DetectedLayout> {
  if (await isDirectory(join(dir, "Image"))) {
    const entries = await entriesOf(join(dir, "Image"));
    return entries.some((entry) => entry.isDirectory() && YEAR_FOLDER.test(entry.name)) ? "byTypeYear" : "byType";
  }
  if (await isDirectory(join(dir, "Video"))) return "byType";
  const entries = await entriesOf(dir);
  if (entries.some((entry) => entry.isDirectory() && MONTH_FOLDER.test(entry.name))) return "byMonth";
  return entries.some((entry) => entry.isFile() && mediaKindOf(entry.name)) ? "flat" : "unknown";
}

export async function resolveFolderLayout(folder: string): Promise<Layout> {
  const settings = await getSettings();
  const [runs, detected] = await Promise.all([
    // Every record: history retention can be larger than listRuns' default window.
    listRuns(Number.MAX_SAFE_INTEGER),
    detectLayout(resolveAccountDir(settings.mediaRoot, folder)),
  ]);
  return resolveLayout(folder, runs, detected === "unknown" ? null : { kind: detected });
}

/**
 * The one counting rule for every layout. Counting by extension keeps `.json` sidecars (`--write-metadata`)
 * and `.part` leftovers out, so a by-type account and a flat account with the same media report the same
 * numbers.
 */
function countFiles(tree: Tree): AccountStats {
  const totals: AccountStats = { images: 0, videos: 0, bytes: 0 };
  for (const { files } of tree.folders) {
    for (const { kind, size } of files) {
      if (kind === "image") totals.images += 1;
      else totals.videos += 1;
      totals.bytes += size;
    }
  }
  return totals;
}

async function accountStats(folder: string, dir: string): Promise<AccountStats> {
  const cached = statsCache.get(folder);
  if (cached && Date.now() - cached.at < ACTIVE_RECOUNT_MS && runQueue.findActive(folder)) return cached.stats;
  const tree = await readTree(dir);
  const stats = cached?.tree === tree ? cached.stats : countFiles(tree);
  remember(statsCache, folder, { tree, stats, at: Date.now() }, STATS_CACHE_MAX);
  return stats;
}

interface AccountListCache {
  root: { path: string; mtimeMs: number; names: string[] } | null;
  /** Keyed by account folder path. Working out a layout lists `Image/`, which can hold thousands of files. */
  layouts: Map<string, { mtimeMs: number; imageMtimeMs: number; layout: DetectedLayout }>;
  /** Goes up each time this is forgotten, so what was read before then isn't kept after it. */
  forgotten: number;
}

function accountList(): AccountListCache {
  return globalSingleton("library.accounts", (): AccountListCache => {
    folderChanges.on("changed", forgetAccountList);
    return { root: null, layouts: new Map(), forgotten: 0 };
  });
}

function forgetAccountList(): void {
  const cache = accountList();
  cache.root = null;
  cache.layouts.clear();
  cache.forgotten += 1;
  invalidateMediaPathCache();
}

/** The folders in the media root, listed again only when something is added to it or removed. */
async function accountFolderNames(mediaRoot: string): Promise<string[]> {
  const cache = accountList();
  const { forgotten } = cache;
  const mtimeMs = await mtimeMsOrZero(mediaRoot);
  if (cache.root?.path === mediaRoot && cache.root.mtimeMs === mtimeMs) return cache.root.names;
  const readAt = Date.now();
  const names = (await entriesOf(mediaRoot)).filter((entry) => entry.isDirectory() && !isReserved(entry.name)).map((entry) => entry.name);
  if (cache.forgotten !== forgotten) return names;
  cache.root = mtimeMs > 0 && isSettled(mtimeMs, readAt) ? { path: mediaRoot, mtimeMs, names } : null;
  return names;
}

async function layoutOf(dir: string): Promise<DetectedLayout> {
  const cache = accountList();
  const { layouts, forgotten } = cache;
  const [mtimeMs, imageMtimeMs] = await Promise.all([mtimeMsOrZero(dir), mtimeMsOrZero(join(dir, "Image"))]);
  const hit = layouts.get(dir);
  if (hit && hit.mtimeMs === mtimeMs && hit.imageMtimeMs === imageMtimeMs) return hit.layout;
  const readAt = Date.now();
  const layout = await detectLayout(dir);
  if (cache.forgotten !== forgotten) return layout;
  if (isSettled(Math.max(mtimeMs, imageMtimeMs), readAt)) remember(layouts, dir, { mtimeMs, imageMtimeMs, layout }, LAYOUTS_CACHE_MAX);
  else layouts.delete(dir);
  return layout;
}

export async function listAccounts(): Promise<LibraryEntry[]> {
  const settings = await getSettings();
  const names = await accountFolderNames(settings.mediaRoot);
  const found = await mapLimit(names, 16, async (name): Promise<LibraryEntry | null> => {
    const dir = join(settings.mediaRoot, name);
    const archive = await archiveOf(dir);
    return archive ? { folder: name, lastRunAt: archive.mtime.toISOString(), layout: await layoutOf(dir) } : null;
  });
  const accounts = found.filter((account): account is LibraryEntry => account !== null);
  if (await isDriveEnabled()) {
    const existing = new Set(accounts.map((account) => account.folder.toLowerCase()));
    for (const remote of await listDriveAccounts()) {
      if (isReserved(remote.account) || !isValidFolderName(remote.account) || existing.has(remote.account.toLowerCase())) continue;
      accounts.push({
        folder: remote.account,
        ...(remote.lastSyncedAt > 0 ? { lastRunAt: new Date(remote.lastSyncedAt).toISOString() } : {}),
        layout: "unknown",
        remote: true,
      });
    }
  }
  return accounts.sort((a, b) => (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0));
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

/** Forgets everything read from an account folder that has gone, or has come back. */
export async function forgetAccountDir(folder: string, dir: string): Promise<void> {
  invalidateAccountStats(folder);
  await forgetTree(dir);
  invalidateMediaPathCache();
  await flushMediaIndex().catch(() => {});
  invalidateMediaIndex(dir);
}

/** Keeps what belongs to a moved folder attached to it. Each part is best effort: the move itself has happened. */
async function moveAccountRecords(source: string, target: string, pausedAccounts: string[]): Promise<void> {
  const warn = (what: string) => (error: unknown) => {
    console.warn(`grabberX: could not ${what} after moving a folder.`, error);
    return false;
  };
  // First, as it needs no wait: a page that asks meanwhile finds the account under the name it has on the disk.
  renameCheckResult(source, target);
  // Early as well: copies whose video is at neither name look like ones to clear up.
  await renameCopies(source, target).catch(warn("move smoothed videos"));
  await import("@/server/smooth/jobs").then(({ renameInJobs }) => renameInJobs(source, target)).catch(warn("move videos waiting to be smoothed"));
  // Pause state and run history stay with the folder, so automatic updates stay paused and non-X or renamed
  // accounts keep their site, handle, and Up-to-date status.
  const key = source.toLowerCase();
  if (pausedAccounts.some((name) => name.toLowerCase() === key)) {
    await updatePausedAccounts((current) => current.map((name) => (name.toLowerCase() === key ? target : name))).catch(warn("update paused accounts"));
  }
  await renameFolderInRuns(source, target).catch(warn("update run history"));
  await renameAccountState(source, target).catch(warn("move favorites"));
  await renameInCheckHistory(source, target);
  await renameCaptions(source, target).catch(warn("move captions"));
  await import("@/server/similar").then(({ renameLooks }) => renameLooks(source, target)).catch(warn("move what the pictures look like"));
  // Also while Drive is off: turned on again, it would list the old name beside this folder and not sync it.
  const wasSelected = await renameDriveAccountSetting(source, target).catch(warn("update Google Drive settings"));
  await renameDriveAccountCatalog(source, target, { trackRemoteRename: wasSelected }).catch(warn("update Google Drive catalog"));
  if (await isDriveEnabled()) getDriveEngine().renameAccountStatus(source, target);
}

/**
 * Renames an account folder inside the media root. A same-drive rename is instant even for
 * gigabytes, and the archive ledger is path-independent, so a moved account never re-downloads.
 * Throws messages meant to be shown to the user as-is.
 */
export async function moveAccountFolder(from: string, to: string): Promise<void> {
  const source = from.trim();
  const target = to.trim();
  if (source === target) throw new Error(`"${target}" is already this folder's name. Type a different name.`);
  if (isReserved(source)) throw new Error(`"${source}" isn't a folder in the library.`);
  if (!isValidFolderName(target)) throw new Error(FOLDER_NAME_MESSAGE);
  if (isReserved(target)) throw new Error(`"${target}" is used by the app itself. Choose a different folder name.`);

  const settings = await getSettings();
  // A folder with spaces or commas in its name can't be opened, but it can be given a name that works.
  const sourceDir = resolveOddFolder(settings.mediaRoot, source);
  if (sourceDir === null) throw new Error(`"${source}" isn't a folder in the library.`);
  const targetDir = resolveAccountDir(settings.mediaRoot, target);

  // A run writing into either name would strand its files, or reopen the old archive, on one side
  // of the move. A run caught between its enqueue claim and its queue registration could still slip
  // past this check; that window is a single request, not worth a cross-module lock yet.
  for (const folder of [source, target]) {
    if (runQueue.findActive(folder)) throw new Error(`An update for ${folder} is queued or running. Wait for it to finish, then rename it again.`);
  }
  if (!(await isDirectory(sourceDir))) {
    const onDrive = async (folder: string) => (await isDriveEnabled()) && (await listDriveAccountFiles(folder, { includeHidden: true })).length > 0;
    if (!(await onDrive(source))) throw new Error(`"${source}" isn't a folder in the library anymore. Refresh and try again.`);
    if (source.toLowerCase() !== target.toLowerCase() && ((await isDirectory(targetDir)) || (await onDrive(target)))) {
      throw new Error(`"${target}" already exists. Choose a different folder name.`);
    }
    // Only on Google Drive: its folder there takes the new name in the next sync.
    await moveAccountRecords(source, target, settings.pausedAccounts);
    forgetAccountList();
    removeFromDriveSoon(1_000);
    return;
  }
  // A case-only rename would trip the existence check on Windows, where asking for the target
  // finds the source. The file system treats it as a rename regardless.
  if (source.toLowerCase() !== target.toLowerCase() && (await isDirectory(targetDir))) {
    throw new Error(`"${target}" already exists. Choose a different folder name.`);
  }

  try {
    // Windows refuses a rename while something holds the folder open (Explorer, an indexer); usually transient.
    await retryTransient(() => rename(sourceDir, targetDir), { attempts: 3, delayMs: 200 });
  } catch (error) {
    console.error(`grabberX: could not move ${source} to ${target}.`, error);
    throw new Error(`"${source}" couldn't be renamed. Close anything using the folder and try again.`);
  } finally {
    // Both keys, in case an earlier folder held cached stats under the target's name.
    statsCache.delete(source);
    statsCache.delete(target);
    forgetAccountList();
    await flushMediaIndex().catch(() => {});
    invalidateMediaIndex(sourceDir);
    invalidateMediaIndex(targetDir);
  }
  await moveAccountRecords(source, target, settings.pausedAccounts);
  // What was read from the files is still true under the new name, so a big account opens as fast as before.
  await moveTree(sourceDir, targetDir)
    .then(async () => {
      const { folders } = await readTree(targetDir);
      await moveMediaIndex(folders.map(({ dir, prefix }) => [join(sourceDir, prefix), dir]));
    })
    .catch((error: unknown) => console.warn("grabberX: could not keep the folder listing of a renamed account.", error));
}

/** True for a folder in the library that can't be opened by its name, only renamed. */
export async function isOddFolder(folder: string): Promise<boolean> {
  const dir = isValidFolderName(folder) ? null : resolveOddFolder((await getSettings()).mediaRoot, folder);
  return dir !== null && isDirectory(dir);
}

async function inspectFolder(dir: string): Promise<{ exists: boolean; lastRunAt?: string }> {
  if (!(await isDirectory(dir))) return { exists: false };
  const archive = await archiveOf(dir);
  if (archive) return { exists: true, lastRunAt: archive.mtime.toISOString() };
  if ((await isDirectory(join(dir, "Image"))) || (await isDirectory(join(dir, "Video")))) return { exists: true };
  return { exists: (await entriesOf(dir)).some((entry) => entry.isFile() && !entry.name.startsWith("archive.sqlite3")) };
}

export async function getAccountHint(input: { site: SiteId; account: string; folder?: string }): Promise<AccountHint> {
  const account = input.account.trim();
  if (account === "") return { kind: "empty" };

  const opened = await openInput({ ...input, account });
  if (!opened.ok) return { kind: "invalid", message: opened.error };
  const { site } = opened.spec;
  const validated = validateAccount(site, opened.spec.account);
  if (!validated.ok) return { kind: "invalid", message: validated.message };

  const override = opened.spec.folder?.trim();
  if (override && !isValidFolderName(override)) return { kind: "invalid", message: FOLDER_NAME_MESSAGE };
  const target = newTikTokSpec({ site, account: validated.account, ...(override ? { folder: override } : {}) });
  const initialFolder = folderNameFor(target);
  if (isReserved(initialFolder)) return { kind: "reserved", folder: initialFolder };

  const [settings, runs] = await Promise.all([getSettings(), listRuns(Number.MAX_SAFE_INTEGER)]);
  const resolved = await resolveDownloadFolder(
    opened.whose ?? target,
    settings.mediaRoot,
    runs,
  );
  if (!resolved.ok) return { kind: "invalid", message: resolved.error };
  const { folder, collidedWith } = resolved;
  if (isReserved(folder)) return { kind: "reserved", folder };

  let dir: string;
  try {
    dir = resolveAccountDir(settings.mediaRoot, folder);
  } catch {
    return { kind: "new", folder, resolvedLayout: { kind: "byType" }, ...(collidedWith ? { collidedWith } : {}) };
  }

  const active = runQueue.findActive(folder);
  if (active) return { kind: "active", runId: active.id, resolvedLayout: await resolveFolderLayout(folder) };

  const state = await inspectFolder(dir);
  // A folder that is gone may still have history, and a new run follows it.
  if (!state.exists) {
    return { kind: "new", folder, resolvedLayout: await resolveFolderLayout(folder), ...(collidedWith ? { collidedWith } : {}) };
  }

  const stats = await accountStats(folder, dir);
  return {
    kind: "exists",
    folder,
    files: stats.images + stats.videos,
    bytes: stats.bytes,
    ...(state.lastRunAt ? { lastRunAt: state.lastRunAt } : {}),
    layout: await detectLayout(dir),
    resolvedLayout: await resolveFolderLayout(folder),
    ...(collidedWith ? { collidedWith } : {}),
  };
}

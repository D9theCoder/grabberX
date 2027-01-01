import "server-only";
import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import type { ActionResult } from "@grabberx/shared/lib/spec";
import { folderKey } from "@/lib/update-spec";
import { listDriveAccountFiles, removeDriveAccount, unhideDriveFiles } from "@/server/drive/catalog";
import { removeFromDriveSoon } from "@/server/drive/removals";
import { isDriveEnabled, setDriveAccountSelected } from "@/server/drive/settings";
import { returnAccountState, takeAccountState } from "@/server/gallery-state";
import type { TakenAccount } from "@/server/gallery-state";
import { forgetAccountDir } from "@/server/library";
import { claimFolders } from "@/server/library-commands";
import { isReserved, isValidFolderName, resolveAccountDir } from "@/server/paths";
import { restoreFolderFromRecycleBin, sendFolderToRecycleBin } from "@/server/recycle";
import type { FolderRefusal } from "@/server/recycle";
import { runQueue } from "@/server/run-queue";
import { globalSingleton } from "@/server/singleton";
import { getSettings, updatePausedAccounts } from "@/server/store";
import { dropCheckResult } from "@/server/update-check-store";
import { forgetInCheckHistory } from "@/server/update-priority";

/**
 * Deleting a whole account folder. It only ever moves to the Recycle Bin: where that can't be done the folder stays.
 * The folder has to be a real one directly inside the library, with the archive grabberX keeps in every account, and
 * nothing may be downloading into it.
 */

/** What went with the folder, kept for Undo. */
interface Removed {
  folder: string;
  /** Null for an account that was only on Google Drive. */
  dir: string | null;
  at: number;
  paused: boolean;
  marks: TakenAccount;
  hiddenOnDrive: string[];
  syncedToDrive: boolean;
}

/** As long as a deleted file's own marks are kept. */
const KEEP_MS = 30 * 60_000;
const removed = () => globalSingleton("account-removal", () => new Map<string, Removed>());

function lastRemoval(account: string): Removed | undefined {
  const list = removed();
  for (const [key, value] of list) if (Date.now() - value.at > KEEP_MS) list.delete(key);
  return list.get(folderKey(account));
}

/** The folder went to the Recycle Bin a moment ago and can still be brought back. */
export function wasJustRemoved(account: string): boolean {
  return lastRemoval(account) !== undefined;
}

const REFUSALS: Record<FolderRefusal, (folder: string) => string> = {
  "too-big": (folder) =>
    `${folder} is bigger than the Recycle Bin on that drive, so Windows would delete it for good. Nothing was deleted. Make the Recycle Bin bigger, or delete the folder in Explorer.`,
  "no-bin": (folder) => `That drive has no Recycle Bin, so ${folder} would be gone for good. Nothing was deleted. Delete the folder in Explorer instead.`,
  failed: (folder) => `${folder} couldn't be moved to the Recycle Bin. Close anything using the folder and try again.`,
};

/** The account's folder when it is safe to move as a whole, or null. */
async function removableDir(mediaRoot: string, folder: string): Promise<string | null> {
  if (!isValidFolderName(folder) || isReserved(folder)) return null;
  const dir = resolveAccountDir(mediaRoot, folder);
  const info = await lstat(dir).catch(() => null);
  if (!info?.isDirectory() || info.isSymbolicLink()) return null;
  const [real, root] = await Promise.all([realpath(dir), realpath(mediaRoot)]).catch(() => [null, null]);
  if (real === null || root === null || folderKey(dirname(real)) !== folderKey(root) || folderKey(basename(real)) !== folderKey(folder)) return null;
  // Only what grabberX made: any other folder in there is the user's own.
  const archive = await lstat(join(dir, "archive.sqlite3")).catch(() => null);
  return archive?.isFile() ? dir : null;
}

const RECORDS = new Set(["archive.sqlite3", "archive.sqlite3-journal", "archive.sqlite3-wal", "archive.sqlite3-shm", "desktop.ini", "thumbs.db"]);

/**
 * Nothing is left but the app's own records: the archive, and the notes saved beside photos and videos. Anything else,
 * or a folder that can't be read, means it is not empty. Read from the disk, never from what is remembered of it.
 */
async function holdsOnlyRecords(dir: string, top = true): Promise<boolean> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!(await holdsOnlyRecords(join(dir, entry.name), false))) return false;
      continue;
    }
    if (!entry.isFile()) return false;
    const name = entry.name.toLowerCase();
    const record = RECORDS.has(name) && (top || !name.startsWith("archive."));
    const note = name.endsWith(".json") && mediaKindOf(name.slice(0, -".json".length)) !== null;
    if (!record && !note) return false;
  }
  return true;
}

const warn = (what: string) => (error: unknown) => console.warn(`grabberX: could not ${what} after deleting a folder.`, error);

async function remove(account: string, onlyWhenEmpty: boolean, always = false): Promise<ActionResult<{ folder: string; onDrive: number }>> {
  const folder = typeof account === "string" ? account.trim() : "";
  const missing = { ok: false, error: "That account isn't in the library." } as const;
  if (!isValidFolderName(folder) || isReserved(folder)) return missing;
  const release = claimFolders(folder);
  if (!release) return { ok: false, error: `${folder} is busy. Try again in a moment.` };
  try {
    await runQueue.whenReady();
    if (runQueue.findActive(folder)) return { ok: false, error: `A download for ${folder} is queued or running. Stop it first.` };
    const settings = await getSettings();
    const dir = await removableDir(settings.mediaRoot, folder);
    const drive = await isDriveEnabled();
    // Its files are only on Google Drive: there is no folder to move, just the copies there.
    const driveOnly = !dir && drive && !onlyWhenEmpty && !(await lstat(resolveAccountDir(settings.mediaRoot, folder)).catch(() => null)) && (await listDriveAccountFiles(folder)).length > 0;
    if (!dir && !driveOnly) return missing;
    if (onlyWhenEmpty) {
      if (!always && !settings.removeEmptyAccounts) return { ok: false, error: "Remove empty accounts is turned off." };
      if (!dir || !(await holdsOnlyRecords(dir)) || (drive && (await listDriveAccountFiles(folder)).length > 0)) return { ok: false, error: `${folder} isn't empty.` };
    }
    if (dir) {
      const sent = await sendFolderToRecycleBin(dir);
      if (!sent.ok) return { ok: false, error: REFUSALS[sent.reason](folder) };
    }

    // The folder has gone, so each of these is best effort.
    const key = folderKey(folder);
    const paused = settings.pausedAccounts.some((name) => folderKey(name) === key);
    const kept: Removed = { folder, dir, at: Date.now(), paused, marks: { albums: [] }, hiddenOnDrive: [], syncedToDrive: false };
    removed().set(key, kept);
    if (dir) await forgetAccountDir(folder, dir);
    if (paused) {
      await updatePausedAccounts((current) => current.filter((name) => folderKey(name) !== key)).catch(warn("update paused accounts"));
    }
    await takeAccountState(folder).then((marks) => void (kept.marks = marks), warn("drop favorites"));
    await forgetInCheckHistory(folder);
    dropCheckResult(folder);
    if (drive) {
      // It stops being listed here now, and goes from Google Drive once no phone has the files either.
      await removeDriveAccount(folder).then((paths) => void (kept.hiddenOnDrive = paths), warn("update the Google Drive catalog"));
      await setDriveAccountSelected(folder, false).then((changed) => void (kept.syncedToDrive = changed), warn("update Google Drive settings"));
      removeFromDriveSoon();
    }
    return { ok: true, data: { folder, onDrive: kept.hiddenOnDrive.length } };
  } catch (error) {
    console.error(`grabberX: could not delete ${folder}.`, error);
    return { ok: false, error: REFUSALS.failed(folder) };
  } finally {
    release();
  }
}

/** Moves an account's folder, with everything in it, to the Recycle Bin. */
export function deleteAccountFolder(account: string): Promise<ActionResult<{ folder: string; onDrive: number }>> {
  return remove(account, false);
}

/** For a folder whose only file just moved to another account: it goes whatever Settings says of empty accounts. */
export function removeEmptiedFolder(account: string): Promise<ActionResult<{ folder: string; onDrive: number }>> {
  return remove(account, true, true);
}

/** After a file was deleted: takes the folder too when that was its last one and the setting asks for it. Never throws. */
export async function removeIfEmpty(account: string): Promise<boolean> {
  if (!(await getSettings().catch(() => null))?.removeEmptyAccounts) return false;
  return (await remove(account, true)).ok;
}

/** Brings a folder that was just deleted back from the Recycle Bin, with its favorites and its place in the library. */
export async function restoreAccountFolder(account: string): Promise<ActionResult<{ folder: string }>> {
  const kept = typeof account === "string" ? lastRemoval(account) : undefined;
  if (!kept) return { ok: false, error: "That folder can't be brought back from here anymore. Restore it from the Recycle Bin." };
  const { folder, dir } = kept;
  const release = claimFolders(folder);
  if (!release) return { ok: false, error: `${folder} is busy. Try again in a moment.` };
  try {
    if (dir && !(await restoreFolderFromRecycleBin(dir))) {
      return { ok: false, error: `${folder} couldn't be brought back. Restore it from the Recycle Bin.` };
    }
    removed().delete(folderKey(folder));
    if (dir) await forgetAccountDir(folder, dir);
    if (kept.paused) {
      await updatePausedAccounts((current) => [...current, folder]).catch(warn("update paused accounts"));
    }
    await returnAccountState(folder, kept.marks).catch(warn("bring back favorites"));
    if (kept.hiddenOnDrive.length > 0) await unhideDriveFiles(folder, kept.hiddenOnDrive).catch(warn("update the Google Drive catalog"));
    if (kept.syncedToDrive) await setDriveAccountSelected(folder, true).catch(warn("update Google Drive settings"));
    return { ok: true, data: { folder } };
  } finally {
    release();
  }
}

/** For Undo after deleting files: brings the folder back first when it went with them. False when that didn't work. */
export async function restoreRemovedAccount(account: string): Promise<boolean> {
  return !wasJustRemoved(account) || (await restoreAccountFolder(account)).ok;
}

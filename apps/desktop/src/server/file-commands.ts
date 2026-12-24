import "server-only";
import { stat } from "node:fs/promises";
import { removeIfEmpty, restoreRemovedAccount } from "@/server/account-removal";
import { findDriveFile, removeDriveFiles, unhideDriveFile } from "@/server/drive/catalog";
import { removeFromDriveSoon } from "@/server/drive/removals";
import { isDriveEnabled } from "@/server/drive/settings";
import { forgetFile, rememberFile } from "@/server/gallery-state";
import { invalidateAccountStats } from "@/server/library";
import { invalidateMediaPathCache, MediaPathError, mediaTargetPath, statMediaFile } from "@/server/media";
import { restoreFromRecycleBin, sendToRecycleBin } from "@/server/recycle";

/**
 * Moves a selection of one account's files to the Recycle Bin, as the desktop does, so a delete from a phone can be
 * undone on the PC. Paths are account-relative and checked like every media path; the archive is left alone, so a
 * later run still skips the files. A file that is already gone counts as deleted.
 */
export async function recycleAccountFiles(account: string, paths: readonly string[]): Promise<{ deleted: string[]; failed: string[]; folderRemoved?: true }> {
  const deleted: string[] = [];
  const failed: string[] = [];
  const found: { path: string; full: string }[] = [];
  const missing: string[] = [];
  for (const path of new Set(paths)) {
    try {
      found.push({ path, full: (await statMediaFile(account, path)).full });
    } catch (error) {
      // Deleted on the PC (or elsewhere) since the phone last listed it: the phone still wants it gone.
      if (error instanceof MediaPathError && error.status === 404) missing.push(path);
      else failed.push(path);
    }
  }
  const driveEnabled = await isDriveEnabled();
  for (const path of missing) {
    deleted.push(path);
    await forgetFile(account, path).catch(() => {});
  }
  const sent = await sendToRecycleBin(found.map((file) => file.full));
  for (const [index, file] of found.entries()) {
    const gone = sent[index] || !(await stat(file.full).catch(() => null));
    if (!gone) {
      failed.push(file.path);
      continue;
    }
    deleted.push(file.path);
    await forgetFile(account, file.path).catch(() => {});
  }
  if (driveEnabled && deleted.length > 0) {
    await removeDriveFiles(account, deleted).catch((error: unknown) => console.warn("grabberX: could not note deleted files for Google Drive.", error));
    removeFromDriveSoon();
  }
  if (deleted.length > 0) invalidateAccountStats(account);
  const folderRemoved = deleted.length > 0 && (await removeIfEmpty(account));
  return { deleted, failed, ...(folderRemoved ? { folderRemoved } : {}) };
}

/**
 * Brings a selection of one account's files back from the Recycle Bin to where they were, for Undo after a delete,
 * with the favorite and resume point the delete took. A file whose place is taken again, or that is no longer in the
 * bin, stays where it is and counts as failed.
 */
export async function restoreAccountFiles(account: string, paths: readonly string[]): Promise<{ restored: string[]; failed: string[] }> {
  const restored: string[] = [];
  const failed: string[] = [];
  const found: { path: string; full: string }[] = [];
  // The folder went with its last file: it comes back first, with its archive, or the files would land in a folder the library doesn't know.
  if (!(await restoreRemovedAccount(account))) return { restored, failed: [...new Set(paths)] };
  for (const path of new Set(paths)) {
    try {
      found.push({ path, full: await mediaTargetPath(account, path) });
    } catch {
      failed.push(path);
    }
  }
  const back = await restoreFromRecycleBin(found.map((file) => file.full));
  const driveEnabled = await isDriveEnabled();
  for (const [index, file] of found.entries()) {
    if (!back[index]) {
      // One that was only on Google Drive, or whose place in the bin is lost: its copy there shows again.
      if (driveEnabled) await unhideDriveFile(account, file.path).catch(() => {});
      (driveEnabled && (await findDriveFile(account, file.path).catch(() => null)) ? restored : failed).push(file.path);
      continue;
    }
    restored.push(file.path);
    await rememberFile(account, file.path).catch(() => {});
    if (driveEnabled) await unhideDriveFile(account, file.path).catch(() => {});
  }
  if (restored.length > 0) {
    invalidateMediaPathCache();
    invalidateAccountStats(account);
  }
  return { restored, failed };
}

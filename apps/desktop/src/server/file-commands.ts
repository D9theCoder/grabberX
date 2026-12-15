import "server-only";
import { stat } from "node:fs/promises";
import { hideDriveFile, unhideDriveFile } from "@/server/drive/catalog";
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
export async function recycleAccountFiles(account: string, paths: readonly string[]): Promise<{ deleted: string[]; failed: string[] }> {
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
    if (driveEnabled) await hideDriveFile(account, path).catch(() => {});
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
    if (driveEnabled) await hideDriveFile(account, file.path).catch(() => {});
  }
  if (deleted.length > 0) invalidateAccountStats(account);
  return { deleted, failed };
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
      failed.push(file.path);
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

import "server-only";
import { stat } from "node:fs/promises";
import { hideDriveFile } from "@/server/drive/catalog";
import { isDriveEnabled } from "@/server/drive/settings";
import { forgetFile } from "@/server/gallery-state";
import { invalidateAccountStats } from "@/server/library";
import { MediaPathError, statMediaFile } from "@/server/media";
import { sendToRecycleBin } from "@/server/recycle";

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

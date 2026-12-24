"use server";

import { stat } from "node:fs/promises";
import { FILE_BATCH } from "@grabberx/shared/lib/gallery";
import type { PostMetadata } from "@grabberx/shared/lib/post-metadata";
import { removeIfEmpty } from "@/server/account-removal";
import { findDriveFile, removeDriveFiles } from "@/server/drive/catalog";
import { removeFromDriveSoon } from "@/server/drive/removals";
import { isDriveEnabled } from "@/server/drive/settings";
import { isPackaged } from "@/server/env";
import { forgetFile } from "@/server/gallery-state";
import { invalidateAccountStats } from "@/server/library";
import { recycleAccountFiles, restoreAccountFiles } from "@/server/file-commands";
import { sendToRecycleBin } from "@/server/recycle";
import { deleteMediaFile, MediaPathError, statMediaFile } from "@/server/media";
import { postMetadataFor } from "@/server/post-metadata";

export type FileDetails =
  | { ok: true; absolutePath: string; size: number; mtimeMs: number; recycle: boolean }
  | { ok: false; error: string };

export type DeleteResult = { ok: true; folderRemoved?: boolean } | { ok: false; error: string };

function messageOf(error: unknown): string {
  return error instanceof MediaPathError ? error.message : "That file couldn't be read.";
}

/** The absolute path is for "Copy path" and for the shell, which moves the file to the Recycle Bin. */
export async function getFileDetails(account: string, path: string): Promise<FileDetails> {
  try {
    const file = await statMediaFile(account, path);
    return {
      ok: true,
      absolutePath: file.full,
      size: file.info.size,
      mtimeMs: file.info.mtimeMs,
      recycle: isPackaged(),
    };
  } catch (error) {
    return { ok: false, error: messageOf(error) };
  }
}

/**
 * Deletes one media file. The archive is not touched, so a later run still skips the file.
 * In the packaged app the shell has already moved the file to the Recycle Bin (`trashed`) and this only checks that it
 * is gone. One the shell would not take is moved there from here. From source a file is deleted for good.
 */
export async function deleteFile(account: string, path: string, trashed: boolean): Promise<DeleteResult> {
  const result = await deleteOne(account, path, trashed);
  return result.ok && (await removeIfEmpty(account)) ? { ok: true, folderRemoved: true } : result;
}

/** The file's copy on Google Drive goes too, when no phone has the file either (`drive/removals.ts`). */
async function removeCopy(account: string, path: string): Promise<void> {
  if (!(await isDriveEnabled())) return;
  await removeDriveFiles(account, [path]).catch((error: unknown) => console.warn("grabberX: could not note a deleted file for Google Drive.", error));
  removeFromDriveSoon();
}

/** Only on Google Drive, so there is nothing here for the Recycle Bin. */
async function isOnlyOnDrive(account: string, path: string): Promise<boolean> {
  if (!(await isDriveEnabled()) || !(await findDriveFile(account, path))) return false;
  return statMediaFile(account, path).then(() => false, (error: unknown) => error instanceof MediaPathError && error.status === 404);
}

async function deleteOne(account: string, path: string, trashed: boolean): Promise<DeleteResult> {
  try {
    if (await isOnlyOnDrive(account, path)) {
      await forgetFile(account, path).catch(() => {});
      await removeCopy(account, path);
      return { ok: true };
    }
    if (trashed) {
      const still = await stat((await statMediaFile(account, path)).full).catch(() => null);
      if (still) return { ok: false, error: "The file is still there. Try again." };
    } else if (isPackaged()) {
      const [recycled] = await sendToRecycleBin([(await statMediaFile(account, path)).full]);
      if (!recycled) return { ok: false, error: "That file couldn't be moved to the Recycle Bin. Close anything using it and try again." };
    } else {
      await deleteMediaFile(account, path);
    }
    invalidateAccountStats(account);
    await forgetFile(account, path).catch(() => {});
    await removeCopy(account, path);
    return { ok: true };
  } catch (error) {
    if (trashed && error instanceof MediaPathError && error.status === 404) {
      invalidateAccountStats(account);
      await forgetFile(account, path).catch(() => {});
      await removeCopy(account, path);
      return { ok: true };
    }
    console.error("grabberX: could not delete a media file.", error);
    return { ok: false, error: "That file couldn't be deleted. Close anything using it and try again." };
  }
}

export type PathsResult = { ok: true; paths: Record<string, string>; recycle: boolean } | { ok: false; error: string };

function joinPath(folder: string, name: string): string {
  return folder === "" ? name : `${folder}/${name}`;
}

/** Absolute paths for a selection, for the shell (Recycle Bin, Show in folder). Unknown names are left out. */
export async function getFilePaths(account: string, folder: string, names: string[]): Promise<PathsResult> {
  if (names.length > FILE_BATCH) return { ok: false, error: "That is too many files at once." };
  const paths: Record<string, string> = {};
  for (const name of names) {
    try {
      paths[name] = (await statMediaFile(account, joinPath(folder, name))).full;
    } catch {
      /* gone or invalid: nothing to act on */
    }
  }
  return { ok: true, paths, recycle: isPackaged() };
}

export type BulkDeleteResult = { ok: true; deleted: string[]; failed: string[]; folderRemoved?: boolean } | { ok: false; error: string };

/**
 * Deletes a selection. As with one file, the archive is left alone so nothing downloads again. `trashed` lists
 * the files the desktop shell already moved to the Recycle Bin; those are only checked.
 */
export async function deleteFiles(
  account: string,
  folder: string,
  names: string[],
  trashed: string[],
): Promise<BulkDeleteResult> {
  if (names.length > FILE_BATCH) return { ok: false, error: "That is too many files at once." };
  const wasTrashed = new Set(trashed);
  const deleted: string[] = [];
  const failed: string[] = [];
  const left = isPackaged() ? names.filter((name) => !wasTrashed.has(name)) : [];
  for (const name of names) {
    if (left.includes(name)) continue;
    const result = await deleteOne(account, joinPath(folder, name), wasTrashed.has(name));
    if (result.ok) deleted.push(name);
    else failed.push(name);
  }
  // What the shell left goes last and in one call, as each call looks up the Recycle Bin first.
  if (left.length > 0) {
    const result = await recycleAccountFiles(account, left.map((name) => joinPath(folder, name)));
    const gone = new Set(result.deleted);
    for (const name of left) (gone.has(joinPath(folder, name)) ? deleted : failed).push(name);
    if (result.folderRemoved) return { ok: true, deleted, failed, folderRemoved: true };
  }
  const folderRemoved = deleted.length > 0 && (await removeIfEmpty(account));
  return { ok: true, deleted, failed, folderRemoved };
}

/** The post's text, date and link from the metadata gallery-dl saved beside the file; null when it saved none. */
export async function getPostMetadata(account: string, path: string): Promise<PostMetadata | null> {
  return postMetadataFor(account, path);
}

export type RestoreResult = { ok: true; restored: string[]; failed: string[] } | { ok: false; error: string };

/** Undo after a delete: brings the files back from the Recycle Bin to where they were. */
export async function restoreFiles(account: string, paths: string[]): Promise<RestoreResult> {
  if (paths.length > FILE_BATCH) return { ok: false, error: "That is too many files at once." };
  if (!isPackaged() && !process.env.GATHER_TEST_RECYCLE_DIR) return { ok: false, error: "Files deleted from source are gone for good." };
  try {
    return { ok: true, ...(await restoreAccountFiles(account, paths)) };
  } catch (error) {
    console.error("grabberX: could not restore files from the Recycle Bin.", error);
    return { ok: false, error: "The files couldn't be brought back. Restore them from the Recycle Bin." };
  }
}

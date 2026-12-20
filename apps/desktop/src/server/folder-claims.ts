import "server-only";
import { folderKey } from "@/lib/update-spec";
import { globalSingleton } from "@/server/singleton";

/**
 * Folders being moved or deleted. Nothing starts in one meanwhile: a run there would recreate the folder under its
 * old name with an empty archive and download the whole account again, and an Undo of the delete would then find
 * the path taken. Kept apart from the library commands so the run queue can check it without importing them.
 */
export const movingFolders = () => globalSingleton("library.moving", () => new Set<string>());

export function isFolderMoving(folder: string): boolean {
  return movingFolders().has(folderKey(folder));
}

/** Refuses a run in a folder that is being moved or deleted. The message is written for display. */
export class FolderBusyError extends Error {
  constructor(readonly folder: string) {
    super(`${folder} is being moved or deleted. Try again in a moment.`);
    this.name = "FolderBusyError";
  }
}

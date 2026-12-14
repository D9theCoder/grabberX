import "server-only";
import { FAVORITE_BATCH } from "@grabberx/shared/lib/gallery";
import { parseRelativePath } from "@/server/media";
import { isReserved, isValidFolderName } from "@/server/paths";

// Shared by the desktop Server Actions and the phone's favorites route; neither trusts its arguments.

const PATH_MAX = 1024;

export function isGalleryAccount(value: unknown): value is string {
  return typeof value === "string" && isValidFolderName(value) && !isReserved(value);
}

/** A post id is a valid one-segment path, so favorite keys and item paths share this check. */
export function isItemPath(value: unknown): value is string {
  if (typeof value !== "string" || value === "" || value.length > PATH_MAX) return false;
  try {
    parseRelativePath(value);
    return true;
  } catch {
    return false;
  }
}

export function isFavoriteKeys(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= FAVORITE_BATCH && value.every(isItemPath);
}

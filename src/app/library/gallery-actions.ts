"use server";

import { revalidatePath } from "next/cache";
import { mediaKindOf } from "@/components/gallery/types";
import { FAVORITE_BATCH } from "@/lib/gallery";
import type { ActionResult } from "@/lib/spec";
import { markSeen, recordOpened, saveResume, setFavorites } from "@/server/gallery-state";
import { parseRelativePath } from "@/server/media";
import { isReserved, isValidFolderName } from "@/server/paths";

// Server actions are plain POSTs that anything on 127.0.0.1 can send, so no argument is trusted. The mobile
// gateway blocks them all.

const PATH_MAX = 1024;
const SECONDS_MAX = 7 * 24 * 60 * 60;

const BAD_ACCOUNT = "That account isn't valid.";

function isAccount(value: unknown): value is string {
  return typeof value === "string" && isValidFolderName(value) && !isReserved(value);
}

/** A post id is a valid one-segment path, so favorite keys and item paths share this check. */
function isItemPath(value: unknown): value is string {
  if (typeof value !== "string" || value === "" || value.length > PATH_MAX) return false;
  try {
    parseRelativePath(value);
    return true;
  } catch {
    return false;
  }
}

function isSeconds(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= SECONDS_MAX;
}

export async function setFavoriteAction(account: string, keys: string[], on: boolean): Promise<ActionResult<null>> {
  if (!isAccount(account)) return { ok: false, error: BAD_ACCOUNT };
  if (Array.isArray(keys) && keys.length > FAVORITE_BATCH) return { ok: false, error: "That is too many files at once." };
  if (!Array.isArray(keys) || keys.length === 0 || typeof on !== "boolean" || !keys.every(isItemPath)) {
    return { ok: false, error: "That favorite isn't valid." };
  }
  try {
    await setFavorites(account, keys, on);
  } catch (error) {
    console.error("grabberX: could not save favorites.", error);
    return { ok: false, error: "Favorites couldn't be saved." };
  }
  revalidatePath("/library", "layout");
  return { ok: true, data: null };
}

export async function markSeenAction(account: string): Promise<ActionResult<null>> {
  if (!isAccount(account)) return { ok: false, error: BAD_ACCOUNT };
  try {
    await markSeen(account);
  } catch (error) {
    console.error("grabberX: could not mark an account as seen.", error);
    return { ok: false, error: "That couldn't be saved." };
  }
  revalidatePath("/library", "layout");
  return { ok: true, data: null };
}

export async function recordOpenedAction(account: string): Promise<void> {
  if (!isAccount(account)) return;
  await recordOpened(account).catch((error: unknown) => {
    console.warn("grabberX: could not record an opened account.", error);
  });
}

export async function saveResumeAction(account: string, path: string, position: number, duration: number): Promise<void> {
  if (!isAccount(account) || !isItemPath(path) || mediaKindOf(path) !== "video") return;
  if (!isSeconds(position) || !isSeconds(duration) || duration === 0) return;
  await saveResume(account, path, position, duration).catch((error: unknown) => {
    console.warn("grabberX: could not save a resume point.", error);
  });
}

"use server";

import { revalidatePath } from "next/cache";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import { FAVORITE_BATCH } from "@grabberx/shared/lib/gallery";
import type { ActionResult } from "@grabberx/shared/lib/spec";
import { isAlbumId } from "@grabberx/shared/lib/albums";
import type { AlbumPost, AlbumSummary } from "@grabberx/shared/lib/albums";
import {
  AlbumError,
  albumSummaries,
  changeAlbumPosts,
  createAlbum,
  deleteAlbum,
  markSeen,
  recordOpened,
  renameAlbum,
  saveResume,
  setFavorites,
} from "@/server/gallery-state";
import { isFavoriteKeys, isGalleryAccount as isAccount, isItemPath } from "@/server/gallery-input";
import { updateChecker } from "@/server/update-check";
import { countOpen } from "@/server/update-priority";

// Server actions are plain POSTs that anything on 127.0.0.1 can send, so no argument is trusted. The mobile
// gateway blocks them all.

const SECONDS_MAX = 7 * 24 * 60 * 60;

const BAD_ACCOUNT = "That account isn't valid.";
const NO_ALBUM = "That album doesn't exist any more.";

function isSeconds(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= SECONDS_MAX;
}

export async function setFavoriteAction(account: string, keys: string[], on: boolean): Promise<ActionResult<null>> {
  if (!isAccount(account)) return { ok: false, error: BAD_ACCOUNT };
  if (Array.isArray(keys) && keys.length > FAVORITE_BATCH) return { ok: false, error: "That is too many files at once." };
  if (!isFavoriteKeys(keys) || typeof on !== "boolean") {
    return { ok: false, error: "That favorite isn't valid." };
  }
  try {
    await setFavorites(account, keys, on);
  } catch (error) {
    console.error("grabberX: could not save favorites.", error);
    return { ok: false, error: "Favorites couldn't be saved." };
  }
  revalidatePath("/library", "layout");
  revalidatePath("/favorites");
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
  revalidatePath("/favorites");
  return { ok: true, data: null };
}

export async function recordOpenedAction(account: string): Promise<void> {
  if (!isAccount(account)) return;
  await recordOpened(account).catch((error: unknown) => {
    console.warn("grabberX: could not record an opened account.", error);
  });
  await countOpen(account);
  // Not waited for: the page has its answer when its version changes.
  void updateChecker.checkOpened(account);
}

export async function saveResumeAction(account: string, path: string, position: number, duration: number): Promise<void> {
  if (!isAccount(account) || !isItemPath(path) || mediaKindOf(path) !== "video") return;
  if (!isSeconds(position) || !isSeconds(duration) || duration === 0) return;
  await saveResume(account, path, position, duration).catch((error: unknown) => {
    console.warn("grabberX: could not save a resume point.", error);
  });
}

// ---- Albums ---------------------------------------------------------------------------------------------

function isAlbumPosts(value: unknown): value is AlbumPost[] {
  return (
    Array.isArray(value) &&
    value.length <= FAVORITE_BATCH &&
    value.every((post) => typeof post === "object" && post !== null && isAccount(post.account) && isItemPath(post.key))
  );
}

/** Runs an album change, turning a refusal into words for the user and anything else into a plain failure. */
async function albumChange<T>(task: () => Promise<T>, failure: string): Promise<ActionResult<T>> {
  try {
    const data = await task();
    revalidatePath("/library", "layout");
    revalidatePath("/favorites");
    return { ok: true, data };
  } catch (error) {
    if (error instanceof AlbumError) return { ok: false, error: error.message };
    console.error("grabberX: could not change an album.", error);
    return { ok: false, error: failure };
  }
}

export async function createAlbumAction(name: string, posts: AlbumPost[] = []): Promise<ActionResult<AlbumSummary>> {
  if (!isAlbumPosts(posts)) return { ok: false, error: "Those files aren't valid." };
  return albumChange(async () => {
    const album = await createAlbum(name, posts);
    return { id: album.id, name: album.name, posts: album.posts.length };
  }, "The album couldn't be made.");
}

export async function renameAlbumAction(id: string, name: string): Promise<ActionResult<null>> {
  if (!isAlbumId(id)) return { ok: false, error: NO_ALBUM };
  return albumChange(async () => {
    await renameAlbum(id, name);
    return null;
  }, "The album couldn't be renamed.");
}

export async function deleteAlbumAction(id: string): Promise<ActionResult<null>> {
  if (!isAlbumId(id)) return { ok: false, error: NO_ALBUM };
  return albumChange(async () => {
    await deleteAlbum(id);
    return null;
  }, "The album couldn't be deleted.");
}

/** Adds posts to an album (`on`) or takes them out. Answers how many changed. */
export async function changeAlbumAction(id: string, posts: AlbumPost[], on: boolean): Promise<ActionResult<number>> {
  if (!isAlbumId(id)) return { ok: false, error: NO_ALBUM };
  if (!isAlbumPosts(posts) || posts.length === 0 || typeof on !== "boolean") return { ok: false, error: "Those files aren't valid." };
  return albumChange(() => changeAlbumPosts(id, posts, on), "The album couldn't be changed.");
}

export async function albumListAction(): Promise<AlbumSummary[]> {
  return albumSummaries().catch(() => []);
}

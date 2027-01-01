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
  markAllSeen,
  markPostsSeen,
  markSeen,
  recordOpened,
  renameAlbum,
  saveResume,
  setFavorites,
  undoAllSeen,
} from "@/server/gallery-state";
import { listNewPosts } from "@/server/gallery-media";
import type { NewPosts } from "@/server/gallery-media";
import { listAccounts } from "@/server/library";
import { searchPosts } from "@/server/post-search";
import { newestPosts } from "@/lib/post-search";
import type { FoundPosts } from "@/lib/post-search";
import { isFavoriteKeys, isGalleryAccount as isAccount, isItemPath } from "@/server/gallery-input";
import { updateChecker } from "@/server/update-check";
import { countOpen } from "@/server/update-priority";

// Server actions are plain POSTs that anything on 127.0.0.1 can send, so no argument is trusted. The mobile
// gateway blocks them all.

const HITS_SHOWN = 24;
const SECONDS_MAX = 7 * 24 * 60 * 60;

const BAD_ACCOUNT = "That account isn't valid.";
const NO_ALBUM = "That album doesn't exist anymore.";

function isSeconds(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= SECONDS_MAX;
}

/** The newest posts that a search finds, to stand under the accounts it finds. */
export async function findPostsAction(text: string): Promise<FoundPosts> {
  const found = typeof text === "string" ? await searchPosts(text, { readOnly: true }) : null;
  return found ? newestPosts(found, HITS_SHOWN) : { posts: [], total: 0, cut: false };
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

const CURSOR_MAX = 2048;

/** The next page of New. */
export async function newPostsAction(after: string): Promise<NewPosts | null> {
  if (typeof after !== "string" || after.length > CURSOR_MAX) return null;
  return listNewPosts(after).catch((error: unknown) => {
    console.error("grabberX: could not list the new posts.", error);
    return null;
  });
}

/** Nothing is rendered again for it: the page keeps showing what was just seen. */
export async function markPostsSeenAction(seen: { account: string; keys: string[] }[]): Promise<boolean> {
  if (!Array.isArray(seen) || seen.length > 1000 || !seen.every((each) => isAccount(each?.account) && isFavoriteKeys(each.keys))) return false;
  const at = Date.now();
  return markPostsSeen(seen.map(({ account, keys }) => ({ account, keys, at }))).then(
    () => true,
    (error: unknown) => {
      console.error("grabberX: could not mark posts as seen.", error);
      return false;
    },
  );
}

/** Marks every account as seen. Answers with what `undoAllSeenAction` needs, or null when it didn't work. */
export async function markAllSeenAction(): Promise<number | null> {
  const at = Date.now();
  try {
    await markAllSeen((await listAccounts()).map(({ folder }) => folder), at);
    return at;
  } catch (error) {
    console.error("grabberX: could not mark everything as seen.", error);
    return null;
  }
}

export async function undoAllSeenAction(at: number): Promise<boolean> {
  return typeof at === "number" && Number.isFinite(at) ? undoAllSeen(at).catch(() => false) : false;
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

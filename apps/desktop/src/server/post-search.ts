import "server-only";
import type { GalleryPost } from "@grabberx/shared/lib/gallery";
import { fileIdOf } from "@grabberx/shared/gallery/sections";
import { isEmptyQuery, parsePostQuery } from "@grabberx/shared/lib/post-query";
import { MAX_FOUND } from "@/lib/post-search";
import type { PostSearch } from "@/lib/post-search";
import { enrichLibraryEntry, folderKey, groupRunsByFolder } from "@/lib/update-spec";
import { findCaptions, hasCaptions, refreshCaptions } from "@/server/caption-index";
import { listPostGroups } from "@/server/gallery-media";
import { peekAccountMarks } from "@/server/gallery-state";
import { listAccounts } from "@/server/library";
import { isValidFolderName, resolveAccountDir } from "@/server/paths";
import { getSettings, listRuns } from "@/server/store";

/** A library read before answers at once; a first read goes on in the background after this. */
const PATIENCE_MS = 1500;

/** Brings what is known of every post up to date. False when that goes on in the background. */
export async function readCaptions(): Promise<boolean> {
  const [settings, accounts, runs] = await Promise.all([getSettings(), listAccounts(), listRuns(Number.MAX_SAFE_INTEGER)]);
  const history = groupRunsByFolder(runs);
  const sources = await Promise.all(
    accounts.filter((account) => !account.remote && isValidFolderName(account.folder)).map(async (account) => {
      const marks = await peekAccountMarks(account.folder);
      return {
        folder: account.folder,
        dir: resolveAccountDir(settings.mediaRoot, account.folder),
        site: marks.source?.site ?? enrichLibraryEntry(account, history.get(folderKey(account.folder)) ?? []).site ?? marks.site,
      };
    }),
  );
  const done = refreshCaptions(sources).then(
    () => true,
    (error: unknown) => {
      console.error("grabberX: could not read the posts' captions.", error);
      return true;
    },
  );
  return Promise.race([done, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), PATIENCE_MS))]);
}

/** Every account's posts with these words in their caption, made in this time. Null for an empty search. */
export async function searchPosts(raw: string, { readOnly = false } = {}): Promise<PostSearch | null> {
  const query = parsePostQuery(raw.slice(0, 200));
  if (isEmptyQuery(query)) return null;
  const { words, from = Number.NEGATIVE_INFINITY, to = Number.POSITIVE_INFINITY } = query;
  let reading = false;
  let found: Map<string, Set<string>> | null = null;
  if (words.length > 0) {
    reading = !(await readCaptions());
    found = await findCaptions(words);
  }
  const matches = (post: GalleryPost, folder: string) =>
    post.postedAt >= from && post.postedAt < to && (found === null || found.get(folderKey(folder))?.has(post.key) === true);

  // Two passes: the newest of all accounts together are kept, whatever account they are in.
  const times: number[] = [];
  const skip = (folder: string) => found !== null && !found.has(folderKey(folder));
  await listPostGroups((posts, _marks, folder) => {
    for (const post of posts) if (matches(post, folder)) times.push(post.postedAt);
    return [];
  }, { readOnly: true, skip });
  const cut = times.length > MAX_FOUND;
  const oldest = cut ? times.sort((a, b) => b - a)[MAX_FOUND - 1]! : Number.NEGATIVE_INFINITY;
  const ids: string[] = [];
  const favorites: string[] = [];
  const groups = await listPostGroups((posts, marks, folder) => {
    const starred = new Set(marks.favorites);
    return posts.filter((post) => {
      if (post.postedAt < oldest || ids.length >= MAX_FOUND || !matches(post, folder)) return false;
      ids.push(fileIdOf(folder, post.key));
      if (starred.has(post.key)) favorites.push(fileIdOf(folder, post.key));
      return true;
    });
  }, { readOnly, skip });
  return { groups, ids, favorites, posts: ids.length, cut, reading, noCaptions: words.length > 0 && !reading && !(await hasCaptions()) };
}

import "server-only";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { fileIdOf } from "@grabberx/shared/gallery/sections";
import { coverChoices, isNewPost, sortPosts, toPosts } from "@grabberx/shared/lib/gallery";
import type { Album } from "@grabberx/shared/lib/albums";
import type { AccountCard, AccountMarks, FavoriteGroup, GalleryItem, GalleryMeta, GalleryPost } from "@grabberx/shared/lib/gallery";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { enrichLibraryEntry, folderKey, groupRunsByFolder } from "@/lib/update-spec";
import { listDriveAccountFiles } from "@/server/drive/catalog";
import { isDriveEnabled } from "@/server/drive/settings";
import { accountSite, getAccountMarks, getAlbum, peekAccountMarks } from "@/server/gallery-state";
import { listAccounts } from "@/server/library";
import { MediaPathError, parseRelativePath, resolveMediaPath } from "@/server/media";
import { completeMeta, knownMeta } from "@/server/media-index";
import { forgetTrees, readTree } from "@/server/media-tree";
import type { Tree } from "@/server/media-tree";
import { remember } from "@/server/pool";
import { runQueue } from "@/server/run-queue";
import { globalSingleton } from "@/server/singleton";
import { getSettings, listRuns } from "@/server/store";

const CACHE_MAX = 512;
/**
 * While a run writes into an account its folders change every second. A small account is recounted often, so new files
 * show as they arrive; a big one at most this often, because reading it takes most of a second.
 */
const ACTIVE_RECOUNT_MAX_MS = 15_000;
const ACTIVE_RECOUNT_MIN_MS = 3_000;
const COVERS = 3;

interface Walk {
  /** The listing the items came from; the walk holds while it is still the current one. */
  tree: Tree;
  items: GalleryItem[];
  at: number;
  /** Grouping 20k files again for every render of every account adds up. */
  posts: Map<SiteId | undefined, GalleryPost[]>;
  stamp?: string;
}

const walkState = () => globalSingleton("gallery-media", () => ({ cache: new Map<string, Walk>() }));

function isSafeName(name: string): boolean {
  try {
    parseRelativePath(name);
    return true;
  } catch {
    return false;
  }
}

function itemsOf(tree: Tree): GalleryItem[] {
  return tree.folders.flatMap(({ prefix, files }) => {
    if (prefix !== "" && !isSafeName(prefix.slice(0, -1))) return [];
    return files.filter((file) => isSafeName(file.name)).map((file) => ({ path: `${prefix}${file.name}`, ...file }));
  });
}

const noAccount = () => new MediaPathError("That account doesn't exist.", 404);

async function accountDirOf(account: string): Promise<string> {
  const { accountDir } = await resolveMediaPath((await getSettings()).mediaRoot, account, "");
  const info = await stat(accountDir).catch(() => null);
  if (!info?.isDirectory()) throw noAccount();
  return accountDir;
}

async function optionalAccountDirOf(account: string): Promise<string | null> {
  try {
    return await accountDirOf(account);
  } catch (error) {
    if (error instanceof MediaPathError && error.status === 404) return null;
    throw error;
  }
}

const driveFiles = async (account: string) => ((await isDriveEnabled()) ? listDriveAccountFiles(account) : []);

async function mergeDriveItems(account: string, localItems: readonly GalleryItem[]): Promise<GalleryItem[]> {
  const localPaths = new Set(localItems.map((item) => item.path));
  const remote = (await driveFiles(account)).filter((file) => !localPaths.has(file.path));
  return [
    ...localItems,
    ...remote.map(({ path, name, size, mtimeMs, kind }) => ({ path, name, size, mtimeMs, addedAt: mtimeMs, kind, remote: true })),
  ];
}

async function addDriveMeta(account: string, items: readonly GalleryItem[], meta: GalleryMeta): Promise<void> {
  const byPath = new Map((await driveFiles(account)).map((entry) => [entry.path, entry]));
  if (byPath.size === 0) return;
  for (const item of items) {
    const remote = byPath.get(item.path);
    if (!remote) continue;
    if (!meta.dimensions[item.path] && remote.width && remote.height) meta.dimensions[item.path] = [remote.width, remote.height];
    if (meta.durations[item.path] === undefined && remote.duration !== undefined) meta.durations[item.path] = remote.duration;
  }
}

/** Reads every folder again the next time it is needed. */
export function forgetWalks(): void {
  walkState().cache.clear();
  forgetTrees();
}

/** Changes when a file of the account is added, removed or replaced, as the account's pages would show it. */
export async function accountStamp(account: string): Promise<string> {
  const localDir = await optionalAccountDirOf(account);
  let base = "remote-only";
  if (localDir) {
    const walk = await walkOf(account, true);
    if (walk.stamp === undefined) {
      let bytes = 0;
      let latest = 0;
      for (const item of walk.items) {
        bytes += item.size;
        if (item.mtimeMs > latest) latest = item.mtimeMs;
      }
      walk.stamp = `${walk.items.length}:${bytes}:${latest}`;
    }
    base = walk.stamp;
  }
  const remote = await driveFiles(account);
  if (remote.length > 0) return `${base}|drive:${remote.length}:${remote.reduce((sum, entry) => sum + entry.size, 0)}`;
  if (!localDir) throw noAccount();
  return base;
}

/**
 * Every media file under the account, whatever folders hold it; the Library counts follow the same rule.
 * `allowStale` lets counts lag a running download instead of re-reading a big account every two seconds.
 */
async function walkOf(account: string, allowStale = false): Promise<Walk> {
  const dir = await accountDirOf(account);
  const key = folderKey(dir);
  const { cache } = walkState();
  const memory = cache.get(key);
  const recountAfter = Math.min(ACTIVE_RECOUNT_MAX_MS, ACTIVE_RECOUNT_MIN_MS + (memory?.items.length ?? 0));
  if (memory && allowStale && Date.now() - memory.at < recountAfter && runQueue.findActive(account)) return memory;
  const at = Date.now();
  const tree = await readTree(dir);
  // Another call may have made the walk of this tree while this one waited.
  const current = cache.get(key);
  if (current?.tree === tree) {
    current.at = at;
    return current;
  }
  return remember(cache, key, { tree, items: itemsOf(tree), at, posts: new Map() }, CACHE_MAX);
}

/** Every media file of one account as one flat list. Throws MediaPathError. `allowStale` as in `walkOf`. */
export async function listAccountMedia(account: string, allowStale = false): Promise<GalleryItem[]> {
  const localDir = await optionalAccountDirOf(account);
  const merged = await mergeDriveItems(account, localDir ? (await walkOf(account, allowStale)).items : []);
  if (!localDir && merged.length === 0) throw noAccount();
  return merged;
}

function byFolder(accountDir: string, items: readonly GalleryItem[]) {
  const folders = new Map<string, { dir: string; items: GalleryItem[] }>();
  for (const item of items) {
    const parent = item.path.slice(0, Math.max(0, item.path.lastIndexOf("/")));
    let folder = folders.get(parent);
    if (!folder) folders.set(parent, (folder = { dir: join(accountDir, ...parseRelativePath(parent)), items: [] }));
    folder.items.push(item);
  }
  return [...folders.values()];
}

function addMeta(into: GalleryMeta, items: readonly GalleryItem[], from: GalleryMeta): void {
  for (const item of items) {
    const dimensions = from.dimensions[item.name];
    const duration = from.durations[item.name];
    if (dimensions) into.dimensions[item.path] = dimensions;
    if (duration !== undefined) into.durations[item.path] = duration;
  }
}

async function accountMeta(account: string, items: readonly GalleryItem[], fill: (accountDir: string, meta: GalleryMeta) => Promise<void>): Promise<GalleryMeta> {
  const accountDir = await optionalAccountDirOf(account);
  const meta: GalleryMeta = { dimensions: {}, durations: {} };
  if (accountDir) await fill(accountDir, meta);
  await addDriveMeta(account, items, meta);
  return meta;
}

/** Sizes and lengths the media index already holds. Opens no media file. */
export function knownAccountMeta(account: string, items: readonly GalleryItem[]): Promise<GalleryMeta> {
  return accountMeta(account, items, async (accountDir, meta) => {
    const folders = byFolder(accountDir, items.filter((item) => !item.remote));
    const known = await Promise.all(folders.map((folder) => knownMeta(folder.dir, folder.items)));
    folders.forEach((folder, index) => addMeta(meta, folder.items, known[index]!));
  });
}

/** Fills in every image size the index is missing. */
export function completeAccountMeta(account: string, items: readonly GalleryItem[]): Promise<GalleryMeta> {
  return accountMeta(account, items, async (accountDir, meta) => {
    // completeMeta drops index entries for names it is not given, so it always gets whole folders.
    const whole = new Map(byFolder(accountDir, (await walkOf(account)).items).map((folder) => [folder.dir, folder.items]));
    for (const wanted of byFolder(accountDir, items.filter((item) => !item.remote))) {
      const all = whole.get(wanted.dir);
      if (all) addMeta(meta, wanted.items, await completeMeta(wanted.dir, all));
    }
  });
}

/**
 * An account's files and its posts, newest first. When every file is on this PC, the grouping already done for
 * the walk is reused. Counts may lag a running download, as in `walkOf`.
 */
async function accountPosts(account: string, site: SiteId | undefined) {
  const localDir = await optionalAccountDirOf(account);
  const walk = localDir ? await walkOf(account, true) : null;
  const items = await mergeDriveItems(account, walk?.items ?? []);
  if (!walk && items.length === 0) throw noAccount();
  const group = () => sortPosts(toPosts(items, site), "newest");
  if (!walk || items.length !== walk.items.length) return { items, posts: group() };
  let posts = walk.posts.get(site);
  if (!posts) walk.posts.set(site, (posts = group()));
  return { items, posts };
}

/** Counts, sizes, new and favorite counts and cover files for the sidebar and Library cards. */
export async function getAccountCard(account: string, site?: SiteId, { readOnly = false } = {}): Promise<AccountCard> {
  const [{ items, posts }, marks] = await Promise.all([accountPosts(account, site), readOnly ? peekAccountMarks(account) : getAccountMarks(account)]);
  const favorites = new Set(marks.favorites);
  const card: AccountCard = {
    folder: account,
    images: 0,
    videos: 0,
    bytes: 0,
    videoBytes: 0,
    newCount: 0,
    favoriteCount: favorites.size === 0 ? 0 : posts.filter((post) => favorites.has(post.key)).length,
    ...(marks.openedAt === undefined ? {} : { openedAt: marks.openedAt }),
    covers: coverChoices(posts, site, (post) => post.items[0]!.path).slice(0, COVERS).map((post) => post.items[0]!),
  };
  for (const item of items) {
    card.bytes += item.size;
    if (item.kind === "video") {
      card.videos += 1;
      card.videoBytes += item.size;
    } else {
      card.images += 1;
    }
    if (item.addedAt > (card.latestAddedAt ?? 0)) card.latestAddedAt = item.addedAt;
  }
  if (items.some((item) => item.addedAt > marks.seenAt)) {
    for (const post of posts) if (isNewPost(post, marks)) card.newCount += post.items.filter((item) => item.addedAt > marks.seenAt).length;
  }
  return card;
}

export interface NewPosts {
  groups: FavoriteGroup[];
  /** Favorites among them, as account and post key. */
  favorites: string[];
  /** Every post nobody has seen yet, on this page and after it. */
  total: number;
  accounts: number;
  /** Where the next page starts; null at the end. */
  next: string | null;
}

/** Posts one page of New holds. */
export const NEW_PAGE = 300;

interface NewRef {
  at: number;
  account: string;
  key: string;
}
const newestFirst = (a: NewRef, b: NewRef) => b.at - a.at || (a.account < b.account ? -1 : a.account > b.account ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

function parseCursor(raw: string | undefined): NewRef | null {
  try {
    const value: unknown = JSON.parse(raw ?? "null");
    if (!Array.isArray(value) || !Number.isFinite(value[0]) || typeof value[1] !== "string" || typeof value[2] !== "string") return null;
    return { at: value[0] as number, account: value[1], key: value[2] };
  } catch {
    return null;
  }
}

/** The posts that came in since they were last seen, by account: what New shows on both apps. */
export async function newPostKeys(): Promise<Map<string, { key: string; at: number }[]>> {
  const found = new Map<string, { key: string; at: number }[]>();
  await listPostGroups(
    (posts, marks, folder) => {
      const fresh = posts.filter((post) => isNewPost(post, marks));
      if (fresh.length > 0) found.set(folder, fresh.map((post) => ({ key: post.key, at: post.postedAt })));
      return [];
    },
    { readOnly: true },
  );
  return found;
}

/**
 * One page of them from every account together, the newest first. `after` names the last post of the page before, so posts
 * seen in the meantime leave no gap.
 */
export async function listNewPosts(after?: string): Promise<NewPosts> {
  const keys = await newPostKeys();
  const from = parseCursor(after);
  const all = [...keys].flatMap(([account, posts]) => posts.map(({ key, at }): NewRef => ({ at, account, key }))).sort(newestFirst);
  const left = from ? all.filter((post) => newestFirst(from, post) < 0) : all;
  const page = left.slice(0, NEW_PAGE);
  const wanted = new Map<string, Set<string>>();
  for (const { account, key } of page) wanted.set(account, (wanted.get(account) ?? new Set()).add(key));
  const favorites: string[] = [];
  const groups = await listPostGroups(
    (posts, marks, folder) => {
      const own = wanted.get(folder);
      if (!own) return [];
      const starred = new Set(marks.favorites);
      const chosen = posts.filter((post) => own.has(post.key));
      for (const { key } of chosen) if (starred.has(key)) favorites.push(fileIdOf(folder, key));
      return chosen;
    },
    { skip: (folder) => !wanted.has(folder) },
  );
  const last = page.at(-1);
  return { groups, favorites, total: all.length, accounts: keys.size, next: last && left.length > page.length ? JSON.stringify([last.at, last.account, last.key]) : null };
}

/** Favorite posts of every account that has any, grouped by account. */
export async function listFavorites({ readOnly = false } = {}): Promise<FavoriteGroup[]> {
  return listPostGroups(keyed((marks) => marks.favorites), { readOnly, skip: (_folder, marks) => marks.favorites.length === 0 });
}

/** The posts of one of the user's albums, grouped by account like the favorites. Null when there is no such album. */
export async function listAlbumGroups(
  id: string,
  { readOnly = false } = {},
): Promise<{ album: Album; groups: FavoriteGroup[]; ids: string[] } | null> {
  const album = await getAlbum(id, { save: !readOnly });
  if (!album) return null;
  const byAccount = new Map<string, string[]>();
  for (const post of album.posts) {
    const key = folderKey(post.account);
    const keys = byAccount.get(key) ?? [];
    keys.push(post.key);
    byAccount.set(key, keys);
  }
  const groups = await listPostGroups(keyed((_marks, folder) => byAccount.get(folderKey(folder)) ?? []), { readOnly, skip: (folder) => !byAccount.has(folderKey(folder)) });
  // By each account's folder as it is on disk, which an album kept under another case may not match.
  const ids = groups.flatMap(({ account }) => (byAccount.get(folderKey(account)) ?? []).map((key) => fileIdOf(account, key)));
  return { album, groups, ids };
}

type Choose = (posts: readonly GalleryPost[], marks: AccountMarks, folder: string) => readonly GalleryPost[];

/** Chooses posts by their keys. */
const keyed =
  (keysOf: (marks: AccountMarks, folder: string) => readonly string[]): Choose =>
  (posts, marks, folder) => {
    const wanted = new Set(keysOf(marks, folder));
    return wanted.size === 0 ? [] : posts.filter((post) => wanted.has(post.key));
  };

/**
 * For each account, the files of the posts `choose` picks, with what the grid needs to show them. `skip` names the
 * accounts that can't have any, whose files are then not read.
 */
export async function listPostGroups(
  choose: Choose,
  { readOnly = false, skip = () => false }: { readOnly?: boolean; skip?: (folder: string, marks: AccountMarks) => boolean } = {},
): Promise<FavoriteGroup[]> {
  const [accounts, runs] = await Promise.all([listAccounts(), listRuns(Number.MAX_SAFE_INTEGER)]);
  const history = groupRunsByFolder(runs);
  const groups = await Promise.all(
    accounts.map(async (account): Promise<FavoriteGroup | null> => {
      const marks = await (readOnly ? peekAccountMarks : getAccountMarks)(account.folder);
      if (skip(account.folder, marks)) return null;
      try {
        const fromHistory = enrichLibraryEntry(account, history.get(folderKey(account.folder)) ?? []).site;
        const site = readOnly ? (marks.source?.site ?? fromHistory ?? marks.site) : await accountSite(account.folder, fromHistory);
        const { posts } = await accountPosts(account.folder, site);
        const items = choose(posts, marks, account.folder).flatMap((post) => post.items);
        if (items.length === 0) return null;
        const meta = await knownAccountMeta(account.folder, items);
        const resume = Object.fromEntries(items.flatMap((item) => (marks.resume[item.path] ? [[item.path, marks.resume[item.path]!] as const] : [])));
        return { account: account.folder, ...(site ? { site } : {}), items, meta, resume };
      } catch (error) {
        console.warn(`grabberX: could not list posts of ${account.folder}.`, error);
        return null;
      }
    }),
  );
  return groups.filter((group) => group !== null);
}

/** Every post of one account in the same form, for sorting through it. */
export async function listAccountPosts(account: string): Promise<NewPosts> {
  const favorites: string[] = [];
  let total = 0;
  const groups = await listPostGroups(
    (posts, marks, folder) => {
      total += posts.length;
      favorites.push(...marks.favorites.map((key) => fileIdOf(folder, key)));
      return posts;
    },
    { skip: (folder) => folderKey(folder) !== folderKey(account) },
  );
  return { groups, favorites, total, accounts: groups.length, next: null };
}

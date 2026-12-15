import "server-only";
import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileIdOf } from "@grabberx/shared/gallery/sections";
import { sortPosts, toPosts } from "@grabberx/shared/lib/gallery";
import type { Album } from "@grabberx/shared/lib/albums";
import type { AccountCard, AccountMarks, FavoriteGroup, GalleryItem, GalleryMeta, GalleryPost } from "@grabberx/shared/lib/gallery";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { enrichLibraryEntry, folderKey, groupRunsByFolder } from "@/lib/update-spec";
import { listDriveAccountFiles } from "@/server/drive/catalog";
import { isDriveEnabled } from "@/server/drive/settings";
import { accountSite, getAccountMarks, getAlbum, peekAccountMarks } from "@/server/gallery-state";
import { listAccounts } from "@/server/library";
import { MediaPathError, parseRelativePath, resolveMediaPath, statAll } from "@/server/media";
import { completeMeta, knownMeta } from "@/server/media-index";
import { remember } from "@/server/pool";
import { runQueue } from "@/server/run-queue";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, getSettings, listRuns, readJson, writeAtomic } from "@/server/store";

const CACHE_MAX = 512;
/**
 * While a run writes into an account its folders change every second. A small account is recounted often, so new files
 * show as they arrive; a big one at most this often, because reading it takes most of a second.
 */
const ACTIVE_RECOUNT_MAX_MS = 15_000;
const ACTIVE_RECOUNT_MIN_MS = 3_000;
const COVERS = 3;

interface Walk {
  items: GalleryItem[];
  /** Every folder read, with the mtime it had just before, to tell whether the walk still holds. */
  folders: [string, number][];
  at: number;
  /** Grouping 20k files again for every render of every account adds up. */
  posts: Map<SiteId | undefined, GalleryPost[]>;
  stamp?: string;
}

const walkState = () =>
  globalSingleton("gallery-media", () => ({
    cache: new Map<string, Walk>(),
    pending: new Map<string, Promise<Walk>>(),
    /** A walk older than this is read again, even if no folder changed: the user asked for a refresh. */
    since: 0,
  }));

async function mtimeMsOrZero(path: string): Promise<number> {
  const info = await stat(path).catch(() => null);
  return info?.mtimeMs ?? 0;
}

function isSafeName(name: string): boolean {
  try {
    parseRelativePath(name);
    return true;
  } catch {
    return false;
  }
}

/** Links and junctions are neither files nor directories to a Dirent, so the recursion never follows one. */
async function walkFolder(dir: string, prefix: string, walk: Walk): Promise<void> {
  walk.folders.push([dir, await mtimeMsOrZero(dir)]);
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: GalleryItem[] = [];
  for (const entry of entries) {
    if (!isSafeName(entry.name)) continue;
    if (entry.isDirectory()) {
      await walkFolder(join(dir, entry.name), `${prefix}${entry.name}/`, walk);
      continue;
    }
    const kind = entry.isFile() ? mediaKindOf(entry.name) : null;
    if (kind) files.push({ path: `${prefix}${entry.name}`, name: entry.name, size: 0, mtimeMs: 0, addedAt: 0, kind });
  }
  const infos = await statAll(files.map((item) => join(dir, item.name)));
  files.forEach((item, index) => {
    const info = infos[index];
    if (info) walk.items.push({ ...item, size: info.size, mtimeMs: info.mtimeMs, addedAt: info.birthtimeMs || info.mtimeMs });
  });
}

async function isCurrent(walk: Walk): Promise<boolean> {
  const mtimes = await Promise.all(walk.folders.map(([dir]) => mtimeMsOrZero(dir)));
  return mtimes.every((mtime, index) => mtime === walk.folders[index]![1]);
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

/** Drops every remembered folder listing. */
export function forgetWalks(): void {
  const state = walkState();
  state.cache.clear();
  state.since = Date.now();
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
  const { cache, pending, since } = walkState();
  // A caller that needs the current files must not join a load that is allowed to hand back an old one.
  const pendingKey = `${allowStale}:${key}`;
  const running = pending.get(pendingKey);
  if (running) return running;

  const load = (async () => {
    const memory = cache.get(key);
    const recountAfter = Math.min(ACTIVE_RECOUNT_MAX_MS, ACTIVE_RECOUNT_MIN_MS + (memory?.items.length ?? 0));
    if (memory && allowStale && Date.now() - memory.at < recountAfter && runQueue.findActive(account)) return memory;
    const cached = memory ?? (await savedWalk(dir));
    // A saved walk carries no time of its own (`at` is 0), so after a refresh it is read from disk once more.
    if (cached && (since === 0 || cached.at >= since) && (await isCurrent(cached))) return memory ?? remember(cache, key, cached, CACHE_MAX);
    const walk: Walk = { items: [], folders: [], at: Date.now(), posts: new Map() };
    await walkFolder(dir, "", walk);
    saveWalk(dir, walk);
    return remember(cache, key, walk, CACHE_MAX);
  })().finally(() => pending.delete(pendingKey));
  pending.set(pendingKey, load);
  return load;
}

// Reading 20,000 files' sizes and times takes most of a second after every restart, so finished walks are kept on
// disk. One holds while every folder it read still has the mtime it had, which any added or removed file changes.
const walkFile = (dir: string) => join(gatherHome(), "walks", `${createHash("sha1").update(folderKey(dir)).digest("hex")}.json`);

async function savedWalk(dir: string): Promise<Walk | null> {
  const saved = (await readJson(walkFile(dir))) as (Pick<Walk, "items" | "folders"> & { v: number }) | undefined;
  if (saved?.v !== 1 || saved.folders?.[0]?.[0] !== dir) return null;
  return { items: saved.items, folders: saved.folders, at: 0, posts: new Map() };
}

function saveWalk(dir: string, { items, folders }: Walk): void {
  void writeAtomic(walkFile(dir), JSON.stringify({ v: 1, folders, items })).catch((error: unknown) => {
    console.warn("grabberX: could not save a folder listing.", error);
  });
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
    covers: posts.slice(0, COVERS).map((post) => post.items[0]!),
  };
  for (const item of items) {
    card.bytes += item.size;
    if (item.kind === "video") {
      card.videos += 1;
      card.videoBytes += item.size;
    } else {
      card.images += 1;
    }
    if (item.addedAt > marks.seenAt) card.newCount += 1;
    if (item.addedAt > (card.latestAddedAt ?? 0)) card.latestAddedAt = item.addedAt;
  }
  return card;
}

/** Favorite posts of every account that has any, grouped by account. */
export async function listFavorites({ readOnly = false } = {}): Promise<FavoriteGroup[]> {
  return listPostGroups((marks) => marks.favorites, { readOnly });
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
  const groups = await listPostGroups((_marks, folder) => byAccount.get(folderKey(folder)) ?? [], { readOnly });
  // By each account's folder as it is on disk, which an album kept under another case may not match.
  const ids = groups.flatMap(({ account }) => (byAccount.get(folderKey(account)) ?? []).map((key) => fileIdOf(account, key)));
  return { album, groups, ids };
}

/** For each account, the files of the posts `keysOf` names, with what the grid needs to show them. */
async function listPostGroups(
  keysOf: (marks: AccountMarks, folder: string) => readonly string[],
  { readOnly = false } = {},
): Promise<FavoriteGroup[]> {
  const [accounts, runs] = await Promise.all([listAccounts(), listRuns(Number.MAX_SAFE_INTEGER)]);
  const history = groupRunsByFolder(runs);
  const groups = await Promise.all(
    accounts.map(async (account): Promise<FavoriteGroup | null> => {
      const marks = await (readOnly ? peekAccountMarks : getAccountMarks)(account.folder);
      const wanted = new Set(keysOf(marks, account.folder));
      if (wanted.size === 0) return null;
      try {
        const fromHistory = enrichLibraryEntry(account, history.get(folderKey(account.folder)) ?? []).site;
        const site = readOnly ? (fromHistory ?? marks.site) : await accountSite(account.folder, fromHistory);
        const { posts } = await accountPosts(account.folder, site);
        const items = posts.filter((post) => wanted.has(post.key)).flatMap((post) => post.items);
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

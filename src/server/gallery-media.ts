import "server-only";
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import { sortPosts, toPosts } from "@grabberx/shared/lib/gallery";
import type { AccountCard, FavoriteGroup, GalleryItem, GalleryMeta, GalleryPost } from "@grabberx/shared/lib/gallery";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { enrichLibraryEntry, folderKey, groupRunsByFolder } from "@/lib/update-spec";
import { accountSite, getAccountMarks, peekAccountMarks } from "@/server/gallery-state";
import { listDriveAccountFiles } from "@/server/drive/catalog";
import { isDriveEnabled } from "@/server/drive/settings";
import { listAccounts } from "@/server/library";
import { MediaPathError, parseRelativePath, resolveMediaPath } from "@/server/media";
import { completeMeta, knownMeta } from "@/server/media-index";
import { runQueue } from "@/server/run-queue";
import { gatherHome, getSettings, listRuns, writeAtomic } from "@/server/store";

const STAT_BATCH = 64;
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

interface WalkState {
  cache: Map<string, Walk>;
  pending: Map<string, Promise<Walk>>;
  /** A walk older than this is read again, even if no folder changed: the user asked for a refresh. */
  since: number;
}

const WALK_STATE = Symbol.for("gather.gallery-media");

function walkState(): WalkState {
  const holder = globalThis as unknown as Record<symbol, WalkState | undefined>;
  return (holder[WALK_STATE] ??= { cache: new Map(), pending: new Map(), since: 0 });
}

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
  for (let index = 0; index < files.length; index += STAT_BATCH) {
    const batch = files.slice(index, index + STAT_BATCH);
    const infos = await Promise.all(batch.map((item) => stat(join(dir, item.name)).catch(() => null)));
    batch.forEach((item, position) => {
      const info = infos[position];
      if (!info) return;
      walk.items.push({ ...item, size: info.size, mtimeMs: info.mtimeMs, addedAt: info.birthtimeMs || info.mtimeMs });
    });
  }
}

/** Every media file under the account, whatever folders hold it; the Library counts follow the same rule. */
async function walkAccount(accountDir: string): Promise<Walk> {
  const walk: Walk = { items: [], folders: [], at: Date.now(), posts: new Map() };
  await walkFolder(accountDir, "", walk);
  return walk;
}

async function isCurrent(walk: Walk): Promise<boolean> {
  const mtimes = await Promise.all(walk.folders.map(([dir]) => mtimeMsOrZero(dir)));
  return mtimes.every((mtime, index) => mtime === walk.folders[index]![1]);
}

async function accountDirOf(account: string): Promise<string> {
  const settings = await getSettings();
  const { accountDir } = await resolveMediaPath(settings.mediaRoot, account, "");
  const info = await stat(accountDir).catch(() => null);
  if (!info?.isDirectory()) throw new MediaPathError("That account doesn't exist.", 404);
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

async function mergeDriveItems(account: string, localItems: readonly GalleryItem[]): Promise<GalleryItem[]> {
  if (!(await isDriveEnabled())) return [...localItems];
  const remoteFiles = await listDriveAccountFiles(account);
  if (remoteFiles.length === 0) return [...localItems];
  const localPaths = new Set(localItems.map((item) => item.path));
  const merged = [...localItems];
  for (const remote of remoteFiles) {
    if (localPaths.has(remote.path)) continue;
    merged.push({
      path: remote.path,
      name: remote.name,
      size: remote.size,
      mtimeMs: remote.mtimeMs,
      addedAt: remote.mtimeMs,
      kind: remote.kind,
      remote: true,
    });
  }
  return merged;
}

async function addDriveMeta(account: string, items: readonly GalleryItem[], meta: GalleryMeta): Promise<void> {
  if (!(await isDriveEnabled())) return;
  const remoteFiles = await listDriveAccountFiles(account);
  if (remoteFiles.length === 0) return;
  const byPath = new Map(remoteFiles.map((entry) => [entry.path, entry]));
  for (const item of items) {
    const remote = byPath.get(item.path);
    if (!remote) continue;
    if (!meta.dimensions[item.path] && remote.width && remote.height) {
      meta.dimensions[item.path] = [remote.width, remote.height];
    }
    if (meta.durations[item.path] === undefined && remote.duration !== undefined) {
      meta.durations[item.path] = remote.duration;
    }
  }
}

function recountAfter(walk: Walk): number {
  return Math.min(ACTIVE_RECOUNT_MAX_MS, ACTIVE_RECOUNT_MIN_MS + walk.items.length);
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
  if (await isDriveEnabled()) {
    const remote = await listDriveAccountFiles(account);
    if (remote.length > 0) {
      const rBytes = remote.reduce((sum, entry) => sum + entry.size, 0);
      return `${base}|drive:${remote.length}:${rBytes}`;
    }
  }
  if (!localDir) throw new MediaPathError("That account doesn't exist.", 404);
  return base;
}

/** `allowStale` lets counts lag a running download instead of re-reading a big account every two seconds. */
async function walkOf(account: string, allowStale = false): Promise<Walk> {
  const dir = await accountDirOf(account);
  const key = folderKey(dir);
  const { cache, pending, since } = walkState();
  // A caller that needs the current files must not join a load that is allowed to hand back an old one.
  const pendingKey = `${allowStale}:${key}`;
  const running = pending.get(pendingKey);
  if (running) return running;

  const remember = (walk: Walk) => {
    cache.delete(key);
    if (cache.size >= CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, walk);
    return walk;
  };

  const load = (async () => {
    const memory = cache.get(key);
    if (memory && allowStale && Date.now() - memory.at < recountAfter(memory) && runQueue.findActive(account)) return memory;
    const cached = memory ?? (await savedWalk(dir));
    // A saved walk carries no time of its own (`at` is 0), so after a refresh it is read from disk once more.
    if (cached && (since === 0 || cached.at >= since) && (await isCurrent(cached))) return memory ?? remember(cached);
    const walk = await walkAccount(dir);
    saveWalk(dir, walk);
    return remember(walk);
  })().finally(() => pending.delete(pendingKey));
  pending.set(pendingKey, load);
  return load;
}

// Reading 20,000 files' sizes and times takes most of a second after every restart, so finished walks are kept on
// disk. One holds while every folder it read still has the mtime it had, which any added or removed file changes.
function walkFile(dir: string): string {
  return join(gatherHome(), "walks", `${createHash("sha1").update(folderKey(dir)).digest("hex")}.json`);
}

async function savedWalk(dir: string): Promise<Walk | null> {
  try {
    const saved = JSON.parse(await readFile(walkFile(dir), "utf8")) as Pick<Walk, "items" | "folders"> & { v: number };
    if (saved.v !== 1 || saved.folders[0]?.[0] !== dir) return null;
    return { items: saved.items, folders: saved.folders, at: 0, posts: new Map() };
  } catch {
    return null;
  }
}

function saveWalk(dir: string, { items, folders }: Walk): void {
  void writeAtomic(walkFile(dir), JSON.stringify({ v: 1, folders, items })).catch((error: unknown) => {
    console.warn("grabberX: could not save a folder listing.", error);
  });
}

/** Every media file of one account as one flat list. Throws MediaPathError. `allowStale` as in `walkOf`. */
export async function listAccountMedia(account: string, allowStale = false): Promise<GalleryItem[]> {
  const localDir = await optionalAccountDirOf(account);
  const localItems = localDir ? (await walkOf(account, allowStale)).items : [];
  const merged = await mergeDriveItems(account, localItems);
  if (!localDir && merged.length === 0) throw new MediaPathError("That account doesn't exist.", 404);
  return merged;
}

interface MediaFolderItems {
  dir: string;
  items: GalleryItem[];
}

function byFolder(accountDir: string, items: readonly GalleryItem[]): MediaFolderItems[] {
  const folders = new Map<string, MediaFolderItems>();
  for (const item of items) {
    const parent = item.path.slice(0, Math.max(0, item.path.lastIndexOf("/")));
    let folder = folders.get(parent);
    if (!folder) {
      folder = { dir: join(accountDir, ...parseRelativePath(parent)), items: [] };
      folders.set(parent, folder);
    }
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

/** Sizes and lengths the media index already holds. Opens no media file. */
export async function knownAccountMeta(account: string, items: readonly GalleryItem[]): Promise<GalleryMeta> {
  const accountDir = await optionalAccountDirOf(account);
  const meta: GalleryMeta = { dimensions: {}, durations: {} };
  if (accountDir) {
    const folders = byFolder(accountDir, items.filter((item) => !item.remote));
    const known = await Promise.all(folders.map((folder) => knownMeta(folder.dir, folder.items)));
    folders.forEach((folder, index) => addMeta(meta, folder.items, known[index]!));
  }
  await addDriveMeta(account, items, meta);
  return meta;
}

/** Fills in every image size the index is missing. */
export async function completeAccountMeta(account: string, items: readonly GalleryItem[]): Promise<GalleryMeta> {
  const accountDir = await optionalAccountDirOf(account);
  const meta: GalleryMeta = { dimensions: {}, durations: {} };
  if (accountDir) {
    // completeMeta drops index entries for names it is not given, so it always gets whole folders.
    const folders = new Map(
      byFolder(accountDir, (await walkOf(account)).items).map((folder) => [folder.dir, folder.items]),
    );
    const localOnly = items.filter((item) => !item.remote);
    for (const wanted of byFolder(accountDir, localOnly)) {
      const whole = folders.get(wanted.dir);
      if (whole) addMeta(meta, wanted.items, await completeMeta(wanted.dir, whole));
    }
  }
  await addDriveMeta(account, items, meta);
  return meta;
}

function postsOf(walk: Walk, site: SiteId | undefined): GalleryPost[] {
  let posts = walk.posts.get(site);
  if (!posts) {
    posts = sortPosts(toPosts(walk.items, site), "newest");
    walk.posts.set(site, posts);
  }
  return posts;
}

/**
 * An account's files and its posts, newest first. When every file is on this PC, the grouping already done for
 * the walk is reused. Counts may lag a running download, as in `walkOf`.
 */
async function accountPosts(account: string, site: SiteId | undefined) {
  const localDir = await optionalAccountDirOf(account);
  const walk = localDir ? await walkOf(account, true) : null;
  const items = await mergeDriveItems(account, walk?.items ?? []);
  if (!walk && items.length === 0) throw new MediaPathError("That account doesn't exist.", 404);
  const posts = walk && items.length === walk.items.length ? postsOf(walk, site) : sortPosts(toPosts(items, site), "newest");
  return { items, posts };
}

/** Counts, sizes, new and favorite counts and cover files for the sidebar and Library cards. */
export async function getAccountCard(account: string, site?: SiteId, { readOnly = false } = {}): Promise<AccountCard> {
  const [{ items, posts }, marks] = await Promise.all([
    accountPosts(account, site),
    readOnly ? peekAccountMarks(account) : getAccountMarks(account),
  ]);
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
  const [accounts, runs] = await Promise.all([listAccounts(), listRuns(Number.MAX_SAFE_INTEGER)]);
  const history = groupRunsByFolder(runs);
  const groups = await Promise.all(
    accounts.map(async (account): Promise<FavoriteGroup | null> => {
      const marks = await (readOnly ? peekAccountMarks : getAccountMarks)(account.folder);
      const favorites = new Set(marks.favorites);
      if (favorites.size === 0) return null;
      try {
        const fromHistory = enrichLibraryEntry(account, history.get(folderKey(account.folder)) ?? []).site;
        const site = readOnly ? (fromHistory ?? marks.site) : await accountSite(account.folder, fromHistory);
        const { posts } = await accountPosts(account.folder, site);
        const items = posts.filter((post) => favorites.has(post.key)).flatMap((post) => post.items);
        if (items.length === 0) return null;
        const meta = await knownAccountMeta(account.folder, items);
        const resume = Object.fromEntries(
          items.flatMap((item) => {
            const point = marks.resume[item.path];
            return point ? [[item.path, point] as const] : [];
          }),
        );
        return { account: account.folder, ...(site ? { site } : {}), items, meta, resume };
      } catch (error) {
        console.warn(`grabberX: could not list favorites of ${account.folder}.`, error);
        return null;
      }
    }),
  );
  return groups.filter((group) => group !== null);
}

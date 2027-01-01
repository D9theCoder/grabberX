import type { NamedAlbum } from "@grabberx/shared/lib/album-name";
import { accountSections, fileIdOf, viewerFiles } from "@grabberx/shared/gallery/sections";
import type { GridSection, GridTile, ViewerFile } from "@grabberx/shared/gallery/sections";
import { coverChoices, storyViewOf } from "@grabberx/shared/lib/gallery";
import type { GalleryFilter, GalleryItem, GallerySort, StoryView } from "@grabberx/shared/lib/gallery";
import { offlineRelPath } from "@grabberx/shared/lib/offline";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { compareNames, postStampOf } from "@grabberx/shared/lib/post-info";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { isStoryPath } from "@grabberx/shared/lib/stories";
import { compareViews, parseViewScore, viewScoreAt } from "@grabberx/shared/lib/view-score";
import type { ViewScore } from "@grabberx/shared/lib/view-score";
import type { Listing } from "./listing";

export interface AlbumCard extends NamedAlbum {
  files: number;
  bytes: number;
  /** When the PC last downloaded into it. */
  updatedAt?: string;
  /** The first file of the newest post. */
  cover?: OfflineIndexFile;
  /** When the newest post was posted, in ms. */
  newestAt?: number;
  /** Which post that is: its id where the file name gives one, else its first file's. */
  newestKey?: string;
}

export type LibrarySort = "opened" | "updated" | "viewed" | "name" | "size" | "files";

export const LIBRARY_SORTS: { value: LibrarySort; label: string }[] = [
  { value: "opened", label: "Last opened" },
  { value: "updated", label: "Last updated" },
  { value: "viewed", label: "Most viewed" },
  { value: "name", label: "Name" },
  { value: "size", label: "Size" },
];
/** The list can also order by file count, as the PC's. */
export const LIST_SORTS: { value: LibrarySort; label: string }[] = [...LIBRARY_SORTS, { value: "files", label: "Files" }];

export const COLUMN_CHOICES = [2, 3, 5] as const;
export type Columns = (typeof COLUMN_CHOICES)[number];

/** How many album covers go across the Library, two at a time from two to six. */
export const HOME_COLUMN_CHOICES = [2, 4, 6] as const;
export type HomeColumns = (typeof HOME_COLUMN_CHOICES)[number];

/**
 * How a pinch changes a grid. `fade` waits until the fingers have spread or closed far enough, then fades the grid out
 * and the new one in, as Android's own screens do; it is the lighter of the two. `live` follows the fingers the whole
 * way, every tile moving with them.
 */
export type PinchMode = "fade" | "live";
export const PINCH_MODES: { value: PinchMode; label: string }[] = [
  { value: "fade", label: "Fade" },
  { value: "live", label: "Live" },
];

/** How an album opens from the Library or Offline: cover flight (default) or classic horizontal slide. */
export type AlbumTransition = "flight" | "slide";
export const ALBUM_TRANSITIONS: { value: AlbumTransition; label: string }[] = [
  { value: "flight", label: "Zoom" },
  { value: "slide", label: "Slide" },
];

/** A saved Library column count, or 2 when it is missing or not one of the choices. */
export function parseHomeColumns(value: unknown): HomeColumns {
  return HOME_COLUMN_CHOICES.find((choice) => choice === value) ?? 2;
}

/** A saved pinch mode, or Live when it is missing or unknown. */
export function parsePinchMode(value: unknown): PinchMode {
  return value === "fade" ? "fade" : "live";
}

/** A saved album transition, or Zoom (cover flight) when missing or unknown. */
export function parseAlbumTransition(value: unknown): AlbumTransition {
  return value === "slide" ? "slide" : "flight";
}

const NO_FILES: readonly OfflineIndexFile[] = [];

// Keyed by the file array rather than the listing: a favorite changes the listing object but not its files, and
// those are what costs a pass over thousands of entries.
const grouped = new WeakMap<readonly OfflineIndexFile[], Map<string, OfflineIndexFile[]>>();
// Both keyed by one account's files, which keep their array while they don't change (`filesByAccount`).
const covers = new WeakMap<readonly OfflineIndexFile[], { site: SiteId | undefined; newest: Newest }>();
const views = new WeakMap<readonly OfflineIndexFile[], { key: string; view: AccountView }>();
let lastGrouped: Map<string, OfflineIndexFile[]> | null = null;

const sameFile = (a: OfflineIndexFile, b: OfflineIndexFile) =>
  a === b || (a.id === b.id && a.v === b.v && a.size === b.size && a.mtime === b.mtime && a.width === b.width && a.height === b.height && a.duration === b.duration);

/** Every account's files, grouped in one pass per file list. The arrays are shared: don't change them. */
export function filesByAccount(listing: Listing): ReadonlyMap<string, readonly OfflineIndexFile[]> {
  let map = grouped.get(listing.files);
  if (!map) {
    map = new Map();
    for (const file of listing.files) {
      const own = map.get(file.account);
      if (own) own.push(file);
      else map.set(file.account, [file]);
    }
    // A new list mostly repeats the last one: what was worked out from an unchanged account still holds.
    for (const [account, own] of map) {
      const before = lastGrouped?.get(account);
      if (before && before.length === own.length && before.every((file, i) => sameFile(file, own[i]!))) map.set(account, before);
    }
    grouped.set(listing.files, map);
    lastGrouped = map;
  }
  return map;
}

export function galleryItem(file: OfflineIndexFile): GalleryItem {
  return {
    path: offlineRelPath(file.folder, file.filename),
    name: file.filename,
    size: file.size,
    mtimeMs: file.mtime,
    addedAt: file.mtime,
    kind: file.kind,
  };
}

/** One pass per account: sorting 20,000 files with a locale-aware compare is far too slow on a phone. */
function newestOf(files: readonly OfflineIndexFile[], site: SiteId | undefined): Newest {
  let cover: OfflineIndexFile | undefined;
  let coverKey = "";
  let coverAt = -Infinity;
  const now = Date.now();
  for (const file of files) {
    const info = postStampOf(file.filename, site, now);
    const key = info?.id ?? file.id;
    const postedAt = info?.postedAt ?? file.mtime;
    if (cover && key === coverKey) {
      if (compareNames(file.filename, cover.filename) < 0) cover = file;
      if (postedAt > coverAt) coverAt = postedAt;
    } else if (postedAt > coverAt) {
      cover = file;
      coverKey = key;
      coverAt = postedAt;
    }
  }
  return cover ? { cover, at: coverAt, key: coverKey } : {};
}

/** A story counts as something new, but the cover is of the newest post. */
function coverOf(files: readonly OfflineIndexFile[], site: SiteId | undefined): Newest {
  const newest = newestOf(files, site);
  const choices = coverChoices(files, site, (file) => offlineRelPath(file.folder, file.filename));
  return choices.length === files.length ? newest : { ...newest, cover: newestOf(choices, site).cover };
}

/** An account's newest post: its first file, and when it was posted (the file's time where the name has none). */
interface Newest {
  cover?: OfflineIndexFile;
  at?: number;
  key?: string;
}

/** Reading every file name for the newest post is the cost of a cover, so it is paid once per account's files. */
function cachedCover(site: SiteId | undefined, files: readonly OfflineIndexFile[]): Newest {
  const held = covers.get(files);
  if (held && held.site === site) return held.newest;
  const newest = coverOf(files, site);
  covers.set(files, { site, newest });
  return newest;
}

export function albumCards(listing: Listing): AlbumCard[] {
  const byAccount = filesByAccount(listing);
  return listing.accounts.map((account) => {
    const files = byAccount.get(account.folder) ?? NO_FILES;
    const { cover, at, key } = cachedCover(account.site, files);
    return {
      folder: account.folder,
      ...(account.site ? { site: account.site } : {}),
      ...(account.account !== undefined ? { account: account.account } : {}),
      files: files.length,
      bytes: account.totalBytes,
      ...(account.lastRunAt ? { updatedAt: account.lastRunAt } : {}),
      cover,
      ...(at !== undefined ? { newestAt: at } : {}),
      ...(key !== undefined ? { newestKey: key } : {}),
    };
  });
}

/** What an album held when it was last looked at: how many files, and its newest post and when that was posted. */
export interface SeenAlbum {
  files: number;
  newestAt?: number;
  newestKey?: string;
}

const seenOf = (files: number, newestAt: number | undefined, newestKey: string | undefined): SeenAlbum => ({
  files,
  ...(newestAt !== undefined ? { newestAt } : {}),
  ...(newestKey !== undefined ? { newestKey } : {}),
});

const seenOfCard = (card: AlbumCard): SeenAlbum => seenOf(card.files, card.newestAt, card.newestKey);

/** What is in one album now, to remember as seen, or null for an album the list doesn't have. */
export function seenAlbum(listing: Listing, folder: string): SeenAlbum | null {
  const account = listing.accounts.find((entry) => entry.folder === folder);
  if (!account) return null;
  const files = filesByAccount(listing).get(folder) ?? NO_FILES;
  const { at, key } = cachedCover(account.site, files);
  return seenOf(files.length, at, key);
}

/** Every album as it is now, all seen: where the phone starts, so a library it already had isn't all new. */
export function seenAlbums(cards: readonly AlbumCard[]): Record<string, SeenAlbum> {
  return Object.fromEntries(cards.map((card) => [card.folder, seenOfCard(card)]));
}

/**
 * Whether files came into an album after it was last opened: another post newer than its newest then, or more files
 * than then (older posts filled in). A newer post counts however many files went meanwhile, and deleting the newest
 * post never does, as the newest left is older. The same post with a later time (a name with no date goes by the
 * file's time, which a rewrite on the PC moves) is not new. What it misses: older posts filled in where as many or
 * more were deleted. An album never opened since the phone started keeping track is new. Nothing is new before `seen`
 * exists, and an empty album never is. Nor is one whose every post was looked at on the PC, where that is known (`unseen`).
 */
export function isNewAlbum(card: AlbumCard, seen: Readonly<Record<string, SeenAlbum>> | null, unseen: ReadonlyMap<string, unknown> | null = null): boolean {
  if (!seen || card.files === 0) return false;
  if (unseen && !unseen.has(card.folder)) return false;
  const before = seen[card.folder];
  if (!before) return true;
  const samePost = card.newestKey !== undefined && card.newestKey === before.newestKey;
  if (!samePost && card.newestAt !== undefined && (before.newestAt === undefined || card.newestAt > before.newestAt)) return true;
  return card.files > before.files;
}

/** `seen` without the albums the list no longer has, or the same object when it has them all. */
export function keepListedAlbums(seen: Readonly<Record<string, SeenAlbum>>, listing: Listing): Readonly<Record<string, SeenAlbum>> {
  const listed = new Set(listing.accounts.map((account) => account.folder));
  const folders = Object.keys(seen);
  if (folders.every((folder) => listed.has(folder))) return seen;
  return Object.fromEntries(folders.filter((folder) => listed.has(folder)).map((folder) => [folder, seen[folder]!]));
}

/** A record kept by folder, with `from`'s entry moved to `to` (a renamed album keeps what was seen and opened). */
export function renamedEntry<T>(record: Readonly<Record<string, T>>, from: string, to: string): Readonly<Record<string, T>> {
  if (!(from in record) || from === to) return record;
  const { [from]: entry, ...rest } = record;
  return { ...rest, [to]: entry! };
}

/** The saved seen albums, or null when there are none yet or they can't be read. */
export function parseSeenAlbums(value: unknown): Record<string, SeenAlbum> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const seen: Record<string, SeenAlbum> = {};
  for (const [folder, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object") continue;
    const { files, newestAt, newestKey } = entry as { files?: unknown; newestAt?: unknown; newestKey?: unknown };
    if (typeof files !== "number" || !Number.isFinite(files)) continue;
    seen[folder] = seenOf(
      files,
      typeof newestAt === "number" && Number.isFinite(newestAt) ? newestAt : undefined,
      typeof newestKey === "string" ? newestKey : undefined,
    );
  }
  return seen;
}

/** The saved "Most viewed" scores, leaving out anything that isn't one. */
export function parseViews(value: unknown): Record<string, ViewScore> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([folder, raw]) => {
    const views = parseViewScore(raw);
    return views ? [[folder, views] as const] : [];
  }));
}

export function sortCards(
  cards: readonly AlbumCard[],
  sort: LibrarySort,
  openedAt: Readonly<Record<string, number>>,
  views: Readonly<Record<string, ViewScore>> = {},
  now: number = Date.now(),
): AlbumCard[] {
  const byName = (a: AlbumCard, b: AlbumCard) => compareNames(a.folder, b.folder);
  const updated = (a: AlbumCard, b: AlbumCard) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
  const score = new Map(sort === "viewed" ? cards.map((card) => [card.folder, viewScoreAt(views[card.folder], now)]) : []);
  return [...cards].sort((a, b) => {
    if (sort === "viewed") {
      return compareViews(score.get(a.folder) ?? 0, score.get(b.folder) ?? 0) || (openedAt[b.folder] ?? 0) - (openedAt[a.folder] ?? 0) || byName(a, b);
    }
    if (sort === "size") return b.bytes - a.bytes || byName(a, b);
    if (sort === "files") return b.files - a.files || byName(a, b);
    if (sort === "updated") return updated(a, b) || byName(a, b);
    if (sort === "opened") return (openedAt[b.folder] ?? 0) - (openedAt[a.folder] ?? 0) || updated(a, b) || byName(a, b);
    return byName(a, b);
  });
}

export interface AccountView {
  sections: GridSection[];
  /** Every file in the grid's order, a post's files together. */
  files: ViewerFile[];
  /** The index data behind a viewer file, by its id. */
  source: Map<string, OfflineIndexFile>;
}

/** The file a tile shows: its post's first. */
export const fileOfTile = (view: AccountView, tile: GridTile) => view.source.get(fileIdOf(tile.account, tile.post.items[0]!.path));

const kindsOf = new WeakMap<readonly OfflineIndexFile[], { posts: boolean; stories: boolean }>();
/** Whether an album offers to show its posts or its stories alone, and what it shows now. */
export function albumStories(listing: Listing | null, folder: string, chosen: StoryView | null = null): ReturnType<typeof storyViewOf> {
  const own = (listing && filesByAccount(listing).get(folder)) ?? NO_FILES;
  let has = kindsOf.get(own);
  if (!has) {
    const isStory = (file: OfflineIndexFile) => isStoryPath(`${file.folder}/`);
    kindsOf.set(own, (has = { posts: own.some((file) => !isStory(file)), stories: own.some(isStory) }));
  }
  return storyViewOf(has, listing?.accounts.find((account) => account.folder === folder)?.site, chosen);
}
export const SORTS: { value: GallerySort; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
];

export function accountView(
  listing: Listing,
  folder: string,
  { filter = "all", stories = "all", sort = "newest", grouped = true }: { filter?: GalleryFilter; stories?: StoryView; sort?: GallerySort; grouped?: boolean } = {},
): AccountView {
  const account = listing.accounts.find((candidate) => candidate.folder === folder);
  const site = account?.site;
  const own = filesByAccount(listing).get(folder) ?? NO_FILES;
  // The same object back means the grid has nothing to lay out or draw again.
  const key = JSON.stringify([folder, site, filter, stories, sort, grouped, account?.favorites, account?.websites]);
  const held = views.get(own);
  if (held?.key === key) return held.view;
  const source = new Map<string, OfflineIndexFile>();
  const items: GalleryItem[] = [];
  for (const file of own) {
    const item = galleryItem(file);
    source.set(file.id, file);
    items.push(item);
  }
  const sections = accountSections({
    account: folder,
    site,
    items,
    filter,
    stories,
    sort,
    favorites: new Set(account?.favorites),
    // "New since your last visit" is marked on the PC, and the listing doesn't carry it.
    seenAt: Number.MAX_SAFE_INTEGER,
    grouped,
    websites: account?.websites,
  });
  const view = { sections, files: viewerFiles(sections), source };
  views.set(own, { key, view });
  return view;
}

export type GridRow =
  | { type: "month"; key: string; title: string; count: number; posts: number }
  | { type: "tiles"; key: string; tiles: { tile: GridTile; index: number }[] };

export interface GridRows {
  rows: GridRow[];
  /** Which rows are month titles, for the sticky header. */
  sticky: number[];
  /** The row holding each tile, by tile index. */
  rowOfTile: number[];
}

/** Flattens month sections into the rows a recycling list draws. Tile indexes match `ViewerFile.tile`. */
export function gridRows(sections: readonly GridSection[], columns: number): GridRows {
  const rows: GridRow[] = [];
  const sticky: number[] = [];
  const rowOfTile: number[] = [];
  let index = 0;
  for (const section of sections) {
    sticky.push(rows.length);
    rows.push({
      type: "month",
      key: section.id,
      title: section.title,
      // Two accounts can hold the same post, and a month of favorites can hold both.
      posts: new Set(section.tiles.map((tile) => fileIdOf(tile.account, tile.post.key))).size,
      count: section.tiles.reduce((sum, tile) => sum + tile.post.items.length, 0),
    });
    for (let start = 0; start < section.tiles.length; start += columns) {
      const tiles = section.tiles.slice(start, start + columns).map((tile) => ({ tile, index: index++ }));
      for (let i = 0; i < tiles.length; i++) rowOfTile.push(rows.length);
      rows.push({ type: "tiles", key: `${section.id}:${start}`, tiles });
    }
  }
  return { rows, sticky, rowOfTile };
}

import { accountSections, favoriteSections, fileIdOf, viewerFiles } from "@/components/gallery/sections";
import type { GridSection, GridTile, ViewerFile } from "@/components/gallery/sections";
import type { GalleryFilter, GalleryItem, GallerySort } from "@/lib/gallery";
import { offlineRelPath } from "@/lib/offline";
import type { OfflineIndexFile } from "@/lib/offline";
import { compareNames, postInfoOf } from "@/lib/post-info";
import type { SiteId } from "@/lib/spec";
import type { Listing } from "./listing";

export interface AlbumCard {
  folder: string;
  files: number;
  bytes: number;
  /** The first file of the newest post. */
  cover?: OfflineIndexFile;
}

export type LibrarySort = "opened" | "name" | "size";

export const LIBRARY_SORTS: { value: LibrarySort; label: string }[] = [
  { value: "opened", label: "Last opened" },
  { value: "name", label: "Name" },
  { value: "size", label: "Size" },
];

export const COLUMN_CHOICES = [2, 3, 5] as const;
export type Columns = (typeof COLUMN_CHOICES)[number];

export function filesByAccount(listing: Listing): Map<string, OfflineIndexFile[]> {
  const map = new Map<string, OfflineIndexFile[]>(listing.accounts.map((account) => [account.folder, []]));
  for (const file of listing.files) map.get(file.account)?.push(file);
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
function coverOf(files: readonly OfflineIndexFile[], site: SiteId | undefined): OfflineIndexFile | undefined {
  let cover: OfflineIndexFile | undefined;
  let coverKey = "";
  let coverAt = -Infinity;
  for (const file of files) {
    const info = postInfoOf(file.filename, site);
    const key = info?.id ?? file.id;
    const postedAt = info?.date?.getTime() ?? file.mtime;
    if (cover && key === coverKey) {
      if (compareNames(file.filename, cover.filename) < 0) cover = file;
      coverAt = Math.max(coverAt, postedAt);
    } else if (postedAt > coverAt) {
      cover = file;
      coverKey = key;
      coverAt = postedAt;
    }
  }
  return cover;
}

export function albumCards(listing: Listing): AlbumCard[] {
  const grouped = filesByAccount(listing);
  return listing.accounts.map((account) => {
    const files = grouped.get(account.folder) ?? [];
    return {
      folder: account.folder,
      files: files.length,
      bytes: account.totalBytes,
      cover: coverOf(files, account.site),
    };
  });
}

export function sortCards(cards: readonly AlbumCard[], sort: LibrarySort, openedAt: Readonly<Record<string, number>>): AlbumCard[] {
  const byName = (a: AlbumCard, b: AlbumCard) => compareNames(a.folder, b.folder);
  return [...cards].sort((a, b) => {
    if (sort === "size") return b.bytes - a.bytes || byName(a, b);
    if (sort === "opened") return (openedAt[b.folder] ?? 0) - (openedAt[a.folder] ?? 0) || byName(a, b);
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

export const FILTERS: { value: GalleryFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "photos", label: "Photos" },
  { value: "videos", label: "Videos" },
  { value: "favorites", label: "Favorites" },
];
export const SORTS: { value: GallerySort; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
];

export function accountView(
  listing: Listing,
  folder: string,
  { filter = "all", sort = "newest" }: { filter?: GalleryFilter; sort?: GallerySort } = {},
): AccountView {
  const account = listing.accounts.find((candidate) => candidate.folder === folder);
  const site = account?.site;
  const source = new Map<string, OfflineIndexFile>();
  const items: GalleryItem[] = [];
  for (const file of listing.files) {
    if (file.account !== folder) continue;
    source.set(file.id, file);
    items.push(galleryItem(file));
  }
  const sections = accountSections({
    account: folder,
    site,
    items,
    filter,
    sort,
    favorites: new Set(account?.favorites),
    // "New since your last visit" is marked on the PC, and the listing doesn't carry it.
    seenAt: Number.MAX_SAFE_INTEGER,
  });
  return { sections, files: viewerFiles(sections), source };
}

/** Favorite posts of every account, one section per account, as the PC's own list. */
export function favoritesView(listing: Listing): AccountView {
  const grouped = filesByAccount(listing);
  const source = new Map<string, OfflineIndexFile>();
  const favorites = new Set<string>();
  const groups = listing.accounts
    .filter((account) => account.favorites?.length)
    .map((account) => {
      for (const key of account.favorites!) favorites.add(fileIdOf(account.folder, key));
      const files = grouped.get(account.folder) ?? [];
      for (const file of files) source.set(file.id, file);
      return { account: account.folder, site: account.site, items: files.map(galleryItem), meta: { dimensions: {}, durations: {} }, resume: {} };
    })
    .sort((a, b) => compareNames(a.account, b.account));
  const sections = favoriteSections(groups, favorites);
  return { sections, files: viewerFiles(sections), source };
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
      posts: section.tiles.length,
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

import { MONTH_NAMES, tileIds, timeSections, viewerFiles } from "@grabberx/shared/gallery/sections";
import type { GridSection, GridTile } from "@grabberx/shared/gallery/sections";
import { filterItems, groupByMonth, postKeyOf, sortPosts, splitPosts, toPosts } from "@grabberx/shared/lib/gallery";
import type { GalleryFilter, GalleryItem, GalleryPost, GallerySort } from "@grabberx/shared/lib/gallery";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { compareNames } from "@grabberx/shared/lib/post-info";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { filesByAccount, galleryItem } from "./library";
import type { AccountView } from "./library";
import type { Listing } from "./listing";

export type FavoritesFilter = Exclude<GalleryFilter, "favorites">;

/** Sections by account, in either order, or every account's posts together: by month, or by day for the last week too, or as `rank` has them. */
export type FavoritesOrder = "name" | "count" | "month" | "date" | "alike";

interface FavoriteAccount {
  account: string;
  site?: SiteId;
  /** The files of its favorite posts. */
  items: GalleryItem[];
  posts: number;
}

export interface Favorites {
  /** Accounts with a favorite, by name. */
  accounts: FavoriteAccount[];
  posts: number;
  source: Map<string, OfflineIndexFile>;
  /** The place of each file, for the order "alike". */
  rank?: ReadonlyMap<string, number>;
}

export interface FavoritesView extends AccountView {
  posts: number;
}

/**
 * Every favorite the phone knows of. It reads the files of each account that has one, so it is worked out once per
 * listing, and `favoritesView` filters and orders what it found.
 */
export function favoritesOf(listing: Listing): Favorites {
  const byAccount = filesByAccount(listing);
  const source = new Map<string, OfflineIndexFile>();
  const accounts: FavoriteAccount[] = [];
  for (const { folder, site, favorites } of listing.accounts) {
    if (!favorites?.length) continue;
    const wanted = new Set(favorites);
    const found = new Set<string>();
    const items: GalleryItem[] = [];
    for (const file of byAccount.get(folder) ?? []) {
      const item = galleryItem(file);
      const key = postKeyOf(item, site);
      if (!wanted.has(key)) continue;
      found.add(key);
      source.set(file.id, file);
      items.push(item);
    }
    if (items.length > 0) accounts.push({ account: folder, site, items, posts: found.size });
  }
  accounts.sort((a, b) => compareNames(a.account, b.account));
  return { accounts, posts: accounts.reduce((sum, account) => sum + account.posts, 0), source };
}

export function favoritesView(
  { accounts, source, rank }: Favorites,
  {
    filter = "all",
    sort = "newest",
    order = "name",
    query = "",
    grouped = true,
    now = 0,
  }: { filter?: FavoritesFilter; sort?: GallerySort; order?: FavoritesOrder; query?: string; grouped?: boolean; now?: number } = {},
): FavoritesView {
  const wanted = query.trim().toLowerCase();
  const shown = accounts
    .filter(({ account }) => account.toLowerCase().includes(wanted))
    .map(({ account, site, items }) => ({ account, site, posts: toPosts(filterItems(items, filter, NO_KEYS, site), site) }))
    .filter(({ posts }) => posts.length > 0);
  if (order === "count") shown.sort((a, b) => b.posts.length - a.posts.length);

  const tilesOf = (account: string, site: SiteId | undefined, posts: readonly GalleryPost[]): GridTile[] =>
    (grouped ? posts : splitPosts(posts)).map((post) => ({ account, site, post }));
  let sections: GridSection[];
  if (order === "alike") {
    const placeOf = (tile: GridTile) => Math.min(...tileIds(tile).map((id) => rank?.get(id) ?? Number.POSITIVE_INFINITY));
    const tiles = shown.flatMap(({ account, site, posts }) => tilesOf(account, site, posts)).map((tile) => ({ tile, place: placeOf(tile) }));
    sections = tiles.length === 0 ? [] : [{ id: "alike", title: "Most alike first", tiles: tiles.sort((a, b) => a.place - b.place).map(({ tile }) => tile) }];
  } else if (order === "date" && sort === "newest") {
    sections = timeSections(shown.flatMap(({ account, site, posts }) => posts.map((post) => ({ account, site, post }))), now, grouped);
  } else if (order === "month" || order === "date") {
    const owner = new Map(shown.flatMap(({ account, site, posts }) => posts.map((post) => [post, { account, site }] as const)));
    sections = groupByMonth(sortPosts([...owner.keys()], sort)).map(({ key, year, month, posts }) => ({
      id: key,
      title: `${MONTH_NAMES[month - 1]} ${year}`,
      month: { year, month },
      tiles: posts.flatMap((post) => {
        const { account, site } = owner.get(post)!;
        return tilesOf(account, site, [post]);
      }),
    }));
  } else {
    sections = shown.map(({ account, site, posts }) => ({ id: account, title: account, tiles: tilesOf(account, site, sortPosts(posts, sort)) }));
  }
  return { sections, files: viewerFiles(sections), source, posts: shown.reduce((sum, { posts }) => sum + posts.length, 0) };
}

const NO_KEYS: ReadonlySet<string> = new Set();

/** The posts behind some tiles, by account, as favorites are saved. */
export function postKeysByAccount(tiles: readonly GridTile[]): Map<string, string[]> {
  const keys = new Map<string, Set<string>>();
  for (const { account, post } of tiles) {
    const own = keys.get(account);
    if (own) own.add(post.key);
    else keys.set(account, new Set([post.key]));
  }
  return new Map([...keys].map(([account, own]) => [account, [...own]]));
}

import { toPosts } from "@grabberx/shared/lib/gallery";
import type { FavoriteGroup, GalleryItem } from "@grabberx/shared/lib/gallery";

/** More than anyone scrolls through; narrowing the search is faster. */
export const MAX_FOUND = 500;

export interface PostSearch {
  groups: FavoriteGroup[];
  /** The posts found, and those of them that are favorites, as account and post key. */
  ids: string[];
  favorites: string[];
  posts: number;
  /** There were more than `MAX_FOUND`; the newest are shown. */
  cut: boolean;
  /** Captions are still being read for the first time, so a later look may find more. */
  reading: boolean;
  /** No saved post has a caption, so words can't find any. */
  noCaptions: boolean;
}

/** The first of a search's posts, for the place where accounts are searched too. */
export interface FoundPosts {
  posts: { account: string; item: GalleryItem; files: number }[];
  total: number;
  cut: boolean;
}

/** The newest posts of all accounts together, each by its first file. */
export function newestPosts({ groups, posts, cut }: PostSearch, most: number): FoundPosts {
  const all = groups.flatMap(({ account, site, items }) => toPosts(items, site).map((post) => ({ account, post })));
  all.sort((a, b) => b.post.postedAt - a.post.postedAt);
  return { posts: all.slice(0, most).map(({ account, post }) => ({ account, item: post.items[0]!, files: post.items.length })), total: posts, cut };
}

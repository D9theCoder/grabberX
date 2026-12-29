import type { FavoriteGroup } from "@grabberx/shared/lib/gallery";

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

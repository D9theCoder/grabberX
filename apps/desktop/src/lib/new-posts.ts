import { toPosts } from "@grabberx/shared/lib/gallery";
import type { FavoriteGroup } from "@grabberx/shared/lib/gallery";

interface Listed {
  groups: readonly Pick<FavoriteGroup, "items" | "site">[];
}

/** How many posts of a later list came in after everything in the one on the screen. */
export function newerPosts(shown: Listed, latest: Listed): number {
  const newest = shown.groups.reduce((most, { items }) => items.reduce((top, { addedAt }) => Math.max(top, addedAt), most), 0);
  return latest.groups.reduce((sum, { items, site }) => sum + toPosts(items.filter(({ addedAt }) => addedAt > newest), site).length, 0);
}

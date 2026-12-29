/** The files the PC found to look like one, as a collection the grid shows. Pure. */
import { offlineRelPath } from "@grabberx/shared/lib/offline";
import type { SimilarAnswer } from "@grabberx/shared/lib/similar";
import { postKeyOf } from "@grabberx/shared/lib/gallery";
import { fileIdOf } from "@grabberx/shared/gallery/sections";
import type { Favorites } from "./favorites";
import { filesByAccount, galleryItem } from "./library";
import type { Listing } from "./listing";
import { newPostsOf } from "./new-posts";

/** Only those files, not the rest of their posts. `rank` is their place, the most alike first. */
export function similarOf(listing: Listing, files: SimilarAnswer["files"]): Favorites {
  const rank = new Map(files.map(({ account, path }, index) => [fileIdOf(account, path), index]));
  const byAccount = filesByAccount(listing);
  const keys = new Map<string, Set<string>>();
  for (const { folder, site } of listing.accounts) {
    const own = (byAccount.get(folder) ?? []).filter((file) => rank.has(fileIdOf(folder, offlineRelPath(file.folder, file.filename))));
    if (own.length > 0) keys.set(folder, new Set(own.map((file) => postKeyOf(galleryItem(file), site))));
  }
  const found = newPostsOf(listing, keys);
  return { ...found, rank, accounts: found.accounts.map((each) => ({ ...each, items: each.items.filter((item) => rank.has(fileIdOf(each.account, item.path))) })) };
}

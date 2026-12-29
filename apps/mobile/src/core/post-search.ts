/** Posts by the words in their caption, which only the PC knows, or by when they were made, which the files' names say. Pure. */
import { toPosts } from "@grabberx/shared/lib/gallery";
import { isEmptyQuery, parsePostQuery } from "@grabberx/shared/lib/post-query";
import { filesByAccount, galleryItem } from "./library";
import type { Listing } from "./listing";
import type { NewAccount } from "./new-posts";

export interface FoundPosts {
  accounts: NewAccount[];
  /** There were more; these are the newest. */
  cut: boolean;
  /** The PC still reads captions, so asking again may find more. */
  reading: boolean;
  /** The PC has no caption at all. */
  noCaptions: boolean;
}

export type SearchKind = "nothing" | "dates" | "words";

/** Whether the phone can answer by itself. A search with a word in it needs the PC, dates or not. */
export function searchKind(raw: string): SearchKind {
  const query = parsePostQuery(raw);
  return isEmptyQuery(query) ? "nothing" : query.words.length > 0 ? "words" : "dates";
}

/** The posts made in the time that was typed, by album. */
export function postsByDate(listing: Listing, raw: string): Map<string, Set<string>> {
  const { from = Number.NEGATIVE_INFINITY, to = Number.POSITIVE_INFINITY } = parsePostQuery(raw);
  const files = filesByAccount(listing);
  const found = new Map<string, Set<string>>();
  for (const { folder, site } of listing.accounts) {
    const keys = toPosts((files.get(folder) ?? []).map(galleryItem), site).filter((post) => post.postedAt >= from && post.postedAt < to).map((post) => post.key);
    if (keys.length > 0) found.set(folder, new Set(keys));
  }
  return found;
}

export const postsFound = ({ accounts }: FoundPosts): Map<string, Set<string>> => new Map(accounts.map(({ folder, keys }) => [folder, new Set(keys)]));

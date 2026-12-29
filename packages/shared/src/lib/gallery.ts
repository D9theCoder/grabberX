import { compareNames, postStampOf } from "./post-info";
import type { MediaKind } from "./media-types";
import { siteDef } from "./sites";
import { isStoryPath } from "./stories";
import type { SiteId } from "./spec";
import type { SavedTake } from "./update-take";
import type { ViewScore } from "./view-score";

export interface GalleryItem {
  /** Account-relative, "/"-separated. The identity of a file for selection, URLs, delete and zip. */
  path: string;
  name: string;
  size: number;
  mtimeMs: number;
  /** When the file appeared on this PC (creation time). gallery-dl may set mtime to the post's date. */
  addedAt: number;
  kind: MediaKind;
  /** True when the file is currently only on Google Drive (fetched on demand through the local cache). */
  remote?: boolean;
}

export interface GalleryPost {
  /** What favorites are stored under: the post id, or the file's path where the name carries none. */
  key: string;
  items: GalleryItem[];
  /** Epoch ms: from the post id where the site encodes it, else the newest modified time. */
  postedAt: number;
}

export type GalleryFilter = "all" | "photos" | "videos" | "favorites";
export const GALLERY_FILTERS: { value: GalleryFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "photos", label: "Photos" },
  { value: "videos", label: "Videos" },
  { value: "favorites", label: "Favorites" },
];
/** Whether an album shows its posts, its stories (highlights are stories too), or both, on top of the filter. */
export type StoryView = "posts" | "all" | "stories";
export const STORY_VIEWS: { value: StoryView; label: string }[] = [
  { value: "all", label: "All" },
  { value: "posts", label: "Posts" },
  { value: "stories", label: "Stories" },
];

/**
 * What an album shows of the two. It starts with its posts where the site has stories; a folder called "Stories" of any
 * other album may hold anything, so that hides nothing by itself. `offered` is false where there is only one of the two,
 * and then all of it shows: an album is never empty because of a choice nobody can see.
 */
export function storyViewOf(has: { posts: boolean; stories: boolean }, site: SiteId | undefined, chosen: StoryView | null): { offered: boolean; view: StoryView } {
  if (!has.posts || !has.stories) return { offered: false, view: "all" };
  return { offered: true, view: chosen ?? (site !== undefined && siteDef(site).stories.length > 0 ? "posts" : "all") };
}

/**
 * What an album's cover is chosen from: its posts where the site has stories, as those are what it opens on, and all of
 * it where there is nothing else.
 */
export function coverChoices<T>(entries: readonly T[], site: SiteId | undefined, pathOf: (entry: T) => string): readonly T[] {
  if (site === undefined || siteDef(site).stories.length === 0) return entries;
  const posts = entries.filter((entry) => !isStoryPath(pathOf(entry)));
  return posts.length > 0 ? posts : entries;
}

export type GallerySort = "newest" | "oldest";
export type ThumbSize = "s" | "m" | "l";

export const ROW_HEIGHT: Record<ThumbSize, number> = { s: 128, m: 196, l: 280 };

/** The most posts one favorite request carries; the page splits a bigger selection. */
export const FAVORITE_BATCH = 5000;
/** The same for the files of one path-lookup or delete request. */
export const FILE_BATCH = 5000;

export interface ResumePoint {
  position: number;
  duration: number;
}

/** Whose files an account's folder holds, as a run names it. Without `account` only the site is known. */
export interface AccountSource {
  site: SiteId;
  account?: string;
  /** The site's own number for the account, which stays when it changes its name (ADR-48). */
  id?: string;
  /** When the user said which account it is (epoch ms). Runs from before then don't say otherwise. */
  at?: number;
}

/** Posts an account's folder misses, kept once the run that left them out is no longer in the history. */
export interface HistoryGap {
  /** When that run began. */
  at: string;
  /** Nothing is missing at or below this post id, or Unix time where the site has none. */
  since?: string;
}

export interface AccountMarks {
  /** Files added after this are "new". */
  seenAt: number;
  /** When single posts were seen, by post key, for those with a file added after `seenAt`. */
  seenPosts?: Record<string, number>;
  openedAt?: number;
  /** How much the account is looked at on this PC, for "Most viewed". */
  views?: ViewScore;
  /** The last site run history gave for the folder. */
  site?: SiteId;
  /** Whose folder it is, once that was settled. Run history is pruned, and this stays. */
  source?: AccountSource;
  /** What its updates take, where the user set that. */
  take?: SavedTake;
  gap?: HistoryGap;
  /** The user made the folder for files of their own (ADR-45). */
  own?: true;
  /** Post keys. */
  favorites: string[];
  /** Keyed by item path. */
  resume: Record<string, ResumePoint>;
}

/** Keyed by item path. */
export interface GalleryMeta {
  dimensions: Record<string, [number, number]>;
  durations: Record<string, number>;
}

export interface AccountCard {
  folder: string;
  images: number;
  videos: number;
  bytes: number;
  videoBytes: number;
  newCount: number;
  /** Favorite posts that still have a file on disk. */
  favoriteCount: number;
  openedAt?: number;
  latestAddedAt?: number;
  /** The first file of up to three of the newest posts, for the cover mosaic. */
  covers: GalleryItem[];
}

export interface FavoriteGroup {
  account: string;
  site?: SiteId;
  /** Only the files of favorite posts. */
  items: GalleryItem[];
  meta: GalleryMeta;
  /** Keyed by path, only for the files above. */
  resume: Record<string, ResumePoint>;
}

interface MonthSection {
  /** "2026-11" */
  key: string;
  year: number;
  /** 1 to 12 */
  month: number;
  posts: GalleryPost[];
}

/** Whether a post has a file that came after it was last seen, by itself or with its whole account. */
export function isNewPost(post: Pick<GalleryPost, "key" | "items">, marks: Pick<AccountMarks, "seenAt" | "seenPosts">): boolean {
  const seen = Math.max(marks.seenAt, seenPostAt(marks.seenPosts, post.key));
  return post.items.some((item) => item.addedAt > seen);
}

/** Own entries only: a post can be called "constructor". */
const seenPostAt = (seen: AccountMarks["seenPosts"], key: string) => (seen && Object.hasOwn(seen, key) ? seen[key]! : 0);

export function postKeyOf(item: Pick<GalleryItem, "name" | "path">, site?: SiteId): string {
  return postStampOf(item.name, site)?.id ?? item.path;
}

/** Groups files into posts, keeping the order each post first appears in. */
export function toPosts(items: readonly GalleryItem[], site?: SiteId): GalleryPost[] {
  const posts = new Map<string, GalleryPost>();
  const now = Date.now();
  for (const item of items) {
    const info = postStampOf(item.name, site, now);
    const key = info?.id ?? item.path;
    const postedAt = info?.postedAt ?? item.mtimeMs;
    const post = posts.get(key);
    if (post) {
      post.items.push(item);
      if (postedAt > post.postedAt) post.postedAt = postedAt;
    } else {
      posts.set(key, { key, items: [item], postedAt });
    }
  }
  for (const post of posts.values()) {
    if (post.items.length > 1) post.items.sort((a, b) => compareNames(a.name, b.name));
  }
  return [...posts.values()];
}

/**
 * Every file as a tile of its own, for when grouping is off. Each keeps its post's key and date, so a favorite stays
 * the post's and the files of a post stay side by side.
 */
export function splitPosts(posts: readonly GalleryPost[]): GalleryPost[] {
  return posts.flatMap((post) =>
    post.items.length === 1 ? [post] : post.items.map((item) => ({ ...post, items: [item] })),
  );
}

export function sortPosts(posts: readonly GalleryPost[], sort: GallerySort): GalleryPost[] {
  const direction = sort === "newest" ? -1 : 1;
  return [...posts].sort((a, b) => (a.postedAt - b.postedAt || compareNames(a.key, b.key)) * direction);
}

export function filterItems(
  items: readonly GalleryItem[],
  filter: GalleryFilter,
  favorites: ReadonlySet<string>,
  site?: SiteId,
): GalleryItem[] {
  if (filter === "all") return [...items];
  if (filter === "favorites") return items.filter((item) => favorites.has(postKeyOf(item, site)));
  const kind: MediaKind = filter === "photos" ? "image" : "video";
  return items.filter((item) => item.kind === kind);
}

export const itemsInView = (items: readonly GalleryItem[], view: StoryView): readonly GalleryItem[] =>
  view === "all" ? items : items.filter((item) => isStoryPath(item.path) === (view === "stories"));

/** `posts` must already be sorted; sections come out in that order. Months are in local time. */
export function groupByMonth(posts: readonly GalleryPost[]): MonthSection[] {
  const sections: MonthSection[] = [];
  let monthStart = Number.NaN;
  let monthEnd = Number.NaN;
  let current: MonthSection | undefined;
  for (const post of posts) {
    const ts = post.postedAt;
    if (current !== undefined && ts >= monthStart && ts < monthEnd) {
      current.posts.push(post);
      continue;
    }
    const date = new Date(ts);
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    // Cache local month bounds so consecutive posts in the same month skip Date + timezone math.
    monthStart = new Date(year, month - 1, 1).getTime();
    monthEnd = new Date(year, month, 1).getTime();
    const key = `${year}-${month < 10 ? "0" : ""}${month}`;
    if (current?.key === key) {
      current.posts.push(post);
    } else {
      current = { key, year, month, posts: [post] };
      sections.push(current);
    }
  }
  return sections;
}

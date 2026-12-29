import { visibleRows, justify } from "./layout";
import type { Row } from "./layout";
import { filterItems, groupByMonth, isNewPost, itemsInView, sortPosts, splitPosts, toPosts } from "../lib/gallery";
import type { FavoriteGroup, GalleryFilter, GalleryItem, GalleryPost, GallerySort, ResumePoint, StoryView } from "../lib/gallery";
import type { SiteId } from "../lib/spec";

export interface GridTile {
  account: string;
  site?: SiteId;
  post: GalleryPost;
}

export interface GridSection {
  id: string;
  title: string;
  tiles: GridTile[];
  month?: { year: number; month: number };
  isNew?: boolean;
}

/** One file as the viewer walks it. `tile` is the position of its post in the grid. */
export interface ViewerFile {
  id: string;
  account: string;
  site?: SiteId;
  item: GalleryItem;
  postKey: string;
  /** 0-based position inside the post. */
  part: number;
  parts: number;
  tile: number;
}

export const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

const RESUME_MIN_SECONDS = 5;
const RESUME_END_FRACTION = 0.95;

/** Names one file, or one post when given its key, across accounts. Account folder names never contain "/". */
export function fileIdOf(account: string, path: string): string {
  return `${account}/${path}`;
}

export function accountSections({
  account,
  site,
  items: every,
  filter,
  stories = "all",
  sort,
  favorites,
  seenAt,
  seenPosts,
  grouped = true,
  websites,
}: {
  account: string;
  site?: SiteId;
  items: readonly GalleryItem[];
  filter: GalleryFilter;
  /** `storyViewOf` says what an album shows. */
  stories?: StoryView;
  sort: GallerySort;
  /** Post keys. */
  favorites: ReadonlySet<string>;
  seenAt: number;
  seenPosts?: Readonly<Record<string, number>>;
  /** A post with several files is one tile. */
  grouped?: boolean;
  /** In Singles: the website of each file, by its path. */
  websites?: Readonly<Record<string, string>>;
}): GridSection[] {
  const items = itemsInView(every, stories);
  // An older PC tells none, and then Singles is laid out as any other account.
  if (websites && items.some((item) => websites[item.path])) {
    return websiteSections(filterItems(items, filter, favorites, site), websites, (own) => {
      const posts = sortPosts(toPosts(own, site), sort);
      return (grouped ? posts : splitPosts(posts)).map((post) => ({ account, site, post }));
    });
  }
  const tileOf = (post: GalleryPost): GridTile => ({ account, site, post });
  let posts = sortPosts(toPosts(filterItems(items, filter, favorites, site), site), sort);
  if (!grouped) posts = splitPosts(posts);
  const sections: GridSection[] = [];

  if (filter === "all" && sort === "newest") {
    const isNew = (post: GalleryPost) => isNewPost(post, { seenAt, seenPosts });
    const fresh = posts.filter(isNew);
    if (fresh.length > 0) {
      sections.push({ id: "new", title: "New since your last visit", isNew: true, tiles: fresh.map(tileOf) });
      posts = posts.filter((post) => !isNew(post));
    }
  }

  for (const { key, year, month, posts: inMonth } of groupByMonth(posts)) {
    const title = `${MONTH_NAMES[month - 1]} ${year}`;
    sections.push({ id: key, title, month: { year, month }, tiles: inMonth.map(tileOf) });
  }
  return sections;
}

export const NO_WEBSITE = "Website not known";

/** One section per website, by name, and last the files nobody knows the website of. */
function websiteSections(items: readonly GalleryItem[], websites: Readonly<Record<string, string>>, tilesOf: (items: GalleryItem[]) => GridTile[]): GridSection[] {
  const bySite = new Map<string, GalleryItem[]>();
  for (const item of items) {
    const name = websites[item.path] ?? "";
    const own = bySite.get(name);
    if (own) own.push(item);
    else bySite.set(name, [item]);
  }
  const names = [...bySite.keys()].filter(Boolean).sort();
  if (bySite.has("")) names.push("");
  return names.map((name) => ({ id: `site:${name}`, title: name || NO_WEBSITE, tiles: tilesOf(bySite.get(name)!) }));
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Posts of any accounts in the order they were made, newest first: today, yesterday and the rest of the last seven days
 * by themselves, then by month. A date ahead of the clock counts as today.
 */
export function timeSections(tiles: readonly GridTile[], now: number, grouped = true): GridSection[] {
  const day = new Date(now);
  const today = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  // By the calendar, so a day of 23 or 25 hours moves nothing.
  const yesterday = new Date(day.getFullYear(), day.getMonth(), day.getDate() - 1).getTime();
  const week = Math.min(yesterday, today - 6 * DAY_MS);
  const recent = [
    { id: "today", title: "Today", from: today },
    { id: "yesterday", title: "Yesterday", from: yesterday },
    { id: "week", title: "Last 7 days", from: week },
  ].map((section) => ({ ...section, tiles: [] as GridTile[] }));
  const older = new Map<GalleryPost, GridTile>();
  for (const tile of tiles) {
    const section = recent.find(({ from }) => tile.post.postedAt >= from);
    if (section) section.tiles.push(tile);
    else older.set(tile.post, tile);
  }
  const newestFirst = (a: GridTile, b: GridTile) => b.post.postedAt - a.post.postedAt || (a.account < b.account ? -1 : a.account > b.account ? 1 : 0) || (a.post.key < b.post.key ? -1 : a.post.key > b.post.key ? 1 : 0);
  const split = (own: GridTile[]) => {
    const sorted = [...own].sort(newestFirst);
    return grouped ? sorted : sorted.flatMap((tile) => splitPosts([tile.post]).map((post) => ({ ...tile, post })));
  };
  return [
    ...recent.filter((section) => section.tiles.length > 0).map(({ id, title, tiles: own }) => ({ id, title, tiles: split(own) })),
    ...groupByMonth(sortPosts([...older.keys()], "newest")).map(({ key, year, month, posts }) => ({
      id: key,
      title: `${MONTH_NAMES[month - 1]} ${year}`,
      month: { year, month },
      tiles: split(posts.map((post) => older.get(post)!)),
    })),
  ];
}

/** Every post of these groups as a tile. */
export function tilesOfGroups(groups: readonly FavoriteGroup[]): GridTile[] {
  return groups.flatMap(({ account, site, items }) => toPosts(items, site).map((post) => ({ account, ...(site ? { site } : {}), post })));
}

/** One section per account, holding only the posts still in `favorites` (ids of account and post key). */
export function favoriteSections(
  groups: readonly FavoriteGroup[],
  favorites: ReadonlySet<string>,
  grouped = true,
): GridSection[] {
  return groups.flatMap(({ account, site, items }) => {
    const posts = toPosts(items, site).filter((post) => favorites.has(fileIdOf(account, post.key)));
    if (posts.length === 0) return [];
    const sorted = sortPosts(posts, "newest");
    const tiles = (grouped ? sorted : splitPosts(sorted)).map((post) => ({ account, site, post }));
    return [{ id: account, title: account, tiles }];
  });
}

/** Drops deleted files, then the posts and sections left empty. */
export function pruneSections(sections: readonly GridSection[], removed: ReadonlySet<string>): GridSection[] {
  if (removed.size === 0) return [...sections];
  return sections.flatMap((section) => {
    const tiles = section.tiles.flatMap((tile) => {
      const items = tile.post.items.filter((item) => !removed.has(fileIdOf(tile.account, item.path)));
      if (items.length === 0) return [];
      return [items.length === tile.post.items.length ? tile : { ...tile, post: { ...tile.post, items } }];
    });
    return tiles.length === 0 ? [] : [{ ...section, tiles }];
  });
}

export function tileIds(tile: GridTile): string[] {
  return tile.post.items.map((item) => fileIdOf(tile.account, item.path));
}

/** Every file in the grid's order, a post's files together. */
export function viewerFiles(sections: readonly GridSection[]): ViewerFile[] {
  return sections
    .flatMap((section) => section.tiles)
    .flatMap(({ account, site, post }, tile) =>
      post.items.map((item, part) => {
        const id = fileIdOf(account, item.path);
        return { id, account, site, item, postKey: post.key, part, parts: post.items.length, tile };
      }),
    );
}

interface SectionBlock {
  section: GridSection;
  top: number;
  rows: Row[];
}

interface GridLayout {
  /** Rows of every section in one list: `start` and `end` index `tiles`, `top` is from the top of the grid. */
  rows: Row[];
  blocks: SectionBlock[];
  tiles: GridTile[];
  height: number;
}

export function layoutSections(
  sections: readonly GridSection[],
  options: {
    aspectOf: (tile: GridTile) => number;
    width: number;
    rowHeight: number;
    gap: number;
    headerHeight: number;
    sectionGap: number;
  },
): GridLayout {
  const { aspectOf, width, rowHeight, gap, headerHeight, sectionGap } = options;
  const tiles = sections.flatMap((section) => section.tiles);
  const rows: Row[] = [];
  const blocks: SectionBlock[] = [];
  if (width <= 0) return { rows, blocks, tiles, height: 0 };

  let top = 0;
  let first = 0;
  for (const section of sections) {
    const own = justify(section.tiles.map(aspectOf), width, rowHeight, gap).map((row) => ({
      ...row,
      start: row.start + first,
      end: row.end + first,
      top: row.top + top + headerHeight,
    }));
    blocks.push({ section, top, rows: own });
    rows.push(...own);
    const last = own.at(-1);
    top = (last ? last.top + last.height : top + headerHeight) + sectionGap;
    first += section.tiles.length;
  }
  return { rows, blocks, tiles, height: Math.max(0, top - sectionGap) };
}

/** The rows near the viewport, keyed by their first tile, for rendering block by block. */
export function shownRowStarts(rows: readonly Row[], from: number, to: number): Set<number> {
  return new Set(visibleRows(rows, from, to).map((row) => row.start));
}

/** The month section covering `offset`; the first month while the offset is still above it. */
export function monthAt(blocks: readonly SectionBlock[], offset: number): string | null {
  let current: string | null = null;
  for (const { section, top } of blocks) {
    if (section.month && (current === null || top <= offset)) current = section.id;
  }
  return current;
}

/** A post's files are selected together: all of them go in, unless all are in already. */
export function toggleIds(selected: ReadonlySet<string>, ids: readonly string[]): Set<string> {
  const next = new Set(selected);
  const remove = ids.every((id) => next.has(id));
  for (const id of ids) {
    if (remove) next.delete(id);
    else next.add(id);
  }
  return next;
}

/** Null where there is nothing worth coming back to: the first seconds, the very end, or an unknown length. */
export function resumePointFor(position: number, duration: number): ResumePoint | null {
  if (!Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0) return null;
  if (position < RESUME_MIN_SECONDS || position > duration * RESUME_END_FRACTION) return null;
  return { position, duration };
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

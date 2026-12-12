import { visibleRows, justify } from "@/components/gallery/layout";
import type { Row } from "@/components/gallery/layout";
import { filterItems, groupByMonth, sortPosts, splitPosts, toPosts } from "@/lib/gallery";
import type {
  FavoriteGroup,
  GalleryFilter,
  GalleryItem,
  GalleryPost,
  GallerySort,
  ResumePoint,
} from "@/lib/gallery";
import type { SiteId } from "@/lib/spec";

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
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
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
  items,
  filter,
  sort,
  favorites,
  seenAt,
  grouped = true,
}: {
  account: string;
  site?: SiteId;
  items: readonly GalleryItem[];
  filter: GalleryFilter;
  sort: GallerySort;
  /** Post keys. */
  favorites: ReadonlySet<string>;
  seenAt: number;
  /** A post with several files is one tile. */
  grouped?: boolean;
}): GridSection[] {
  const tileOf = (post: GalleryPost): GridTile => ({ account, site, post });
  let posts = sortPosts(toPosts(filterItems(items, filter, favorites, site), site), sort);
  if (!grouped) posts = splitPosts(posts);
  const sections: GridSection[] = [];

  if (filter === "all" && sort === "newest") {
    const isNew = (post: GalleryPost) => post.items.some((item) => item.addedAt > seenAt);
    const fresh = posts.filter(isNew);
    if (fresh.length > 0) {
      sections.push({ id: "new", title: "New since your last visit", isNew: true, tiles: fresh.map(tileOf) });
      posts = posts.filter((post) => !isNew(post));
    }
  }

  for (const month of groupByMonth(posts)) {
    sections.push({
      id: month.key,
      title: `${MONTH_NAMES[month.month - 1]} ${month.year}`,
      month: { year: month.year, month: month.month },
      tiles: month.posts.map(tileOf),
    });
  }
  return sections;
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
      post.items.map((item, part) => ({
        id: fileIdOf(account, item.path),
        account,
        site,
        item,
        postKey: post.key,
        part,
        parts: post.items.length,
        tile,
      })),
    );
}

export interface SectionBlock {
  section: GridSection;
  top: number;
  rows: Row[];
}

export interface GridLayout {
  /** Rows of every section in one list: `start` and `end` index `tiles`, `top` is from the top of the grid. */
  rows: Row[];
  blocks: SectionBlock[];
  tiles: GridTile[];
  height: number;
}

export function layoutSections(
  sections: readonly GridSection[],
  {
    aspectOf,
    width,
    rowHeight,
    gap,
    headerHeight,
    sectionGap,
  }: {
    aspectOf: (tile: GridTile) => number;
    width: number;
    rowHeight: number;
    gap: number;
    headerHeight: number;
    sectionGap: number;
  },
): GridLayout {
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
  for (const block of blocks) {
    if (!block.section.month) continue;
    if (current === null || block.top <= offset) current = block.section.id;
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

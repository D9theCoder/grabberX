import type { AccountMarks, GalleryItem, GalleryMeta } from "@grabberx/shared/lib/gallery";
import type { RunStatus, SiteId } from "@grabberx/shared/lib/spec";

/** What an account page shows besides its files. Small, so it is always sent whole. */
export interface AccountFacts {
  site?: SiteId;
  /** Present when this folder holds runs or archive entries from more than one site (primary site first). */
  mixedSites?: SiteId[];
  marks: AccountMarks;
  /** In Singles: the website of each file, by its path. */
  websites?: Record<string, string>;
  /** Only the user's own files are here, with no account to update (ADR-45). */
  ownFiles?: boolean;
  /** As in `LibraryEntry`. */
  account?: string;
  needsAccount?: boolean;
  lastRunAt?: string;
  runStatus?: RunStatus;
  /** What the last check found to download. */
  waiting?: { newFiles: number; more: boolean };
  hasLocalFolder: boolean;
  /** Its folder was just moved to the Recycle Bin. */
  removed: boolean;
  grouped: boolean;
  /** The clock the "Updated 5 minutes ago" text counts from. */
  now: number;
  /** The page's fingerprint this was read at (`page-version.ts`). */
  version: string;
}

/** An account's files as one page has them, with the name the server knows that list by. */
export interface AccountFiles {
  token: string;
  items: GalleryItem[];
  meta: GalleryMeta;
}

/**
 * The way from the list named `base` to the list named `token`. Without a `base` the list is whole: the server no
 * longer knew the one the page had.
 */
export interface FileChanges {
  token: string;
  base?: string;
  /** New files, and files whose size or time changed. */
  items: GalleryItem[];
  removed: string[];
  meta: GalleryMeta;
}

export type AccountChanges = AccountFacts & { files: FileChanges };

const same = (a: GalleryItem, b: GalleryItem) =>
  a === b || (a.size === b.size && a.mtimeMs === b.mtimeMs && a.addedAt === b.addedAt && a.remote === b.remote);

export function changesBetween(before: readonly GalleryItem[], after: readonly GalleryItem[]): { items: GalleryItem[]; removed: string[] } {
  if (before === after) return { items: [], removed: [] };
  const left = new Map(before.map((item) => [item.path, item]));
  const items: GalleryItem[] = [];
  for (const item of after) {
    const old = left.get(item.path);
    left.delete(item.path);
    if (!old || !same(old, item)) items.push(item);
  }
  return { items, removed: [...left.keys()] };
}

/** The list after the changes, or null when they start from another list than this one. */
export function applyChanges(files: AccountFiles, { token, base, items, removed, meta }: FileChanges): AccountFiles | null {
  if (base === undefined) return { token, items, meta };
  if (base !== files.token) return null;
  const merged = {
    dimensions: { ...files.meta.dimensions, ...meta.dimensions },
    durations: { ...files.meta.durations, ...meta.durations },
  };
  // The same list, so nothing is sorted or laid out again for a change of the run's state alone.
  if (items.length === 0 && removed.length === 0) return { token, items: files.items, meta: files.meta };
  const replaced = new Set([...removed, ...items.map((item) => item.path)]);
  return { token, items: [...files.items.filter((item) => !replaced.has(item.path)), ...items], meta: merged };
}

import type { OfflineIndexAccount, OfflineIndexFile, OfflineIndexResponse } from "@grabberx/shared/lib/offline";

/** The PC's library as the phone last saw it. This is what is kept on the phone. */
export interface Listing {
  version: string;
  fetchedAt: number;
  accounts: OfflineIndexAccount[];
  files: OfflineIndexFile[];
}

/**
 * Folds the PC's answer into what the phone holds. Null means the changes can't be applied (nothing to apply
 * them to, or the result doesn't match the PC's file count) and the whole list has to be asked for.
 */
export function applyIndex(previous: Listing | null, response: OfflineIndexResponse, now: number): Listing | null {
  const base = { version: response.version, fetchedAt: now, accounts: response.accounts };
  if (!response.incremental) return { ...base, files: response.files };
  if (!previous) return null;

  let files = previous.files;
  const removed = response.removed ?? [];
  if (response.files.length > 0 || removed.length > 0) {
    const byId = new Map(files.map((file) => [file.id, file]));
    for (const id of removed) byId.delete(id);
    for (const file of response.files) byId.set(file.id, file);
    files = [...byId.values()];
  }
  return files.length === response.totalFiles ? { ...base, files } : null;
}

/** The listing as it is once these files are gone, so they leave the screen before the PC is asked again. */
export function withoutFiles(listing: Listing, ids: ReadonlySet<string>): Listing {
  const gone = listing.files.filter((file) => ids.has(file.id));
  if (gone.length === 0) return listing;
  const accounts = listing.accounts.map((account) => {
    const own = gone.filter((file) => file.account === account.folder);
    if (own.length === 0) return account;
    const videos = own.filter((file) => file.kind === "video").length;
    return {
      ...account,
      imageCount: Math.max(0, account.imageCount - (own.length - videos)),
      videoCount: Math.max(0, account.videoCount - videos),
      totalBytes: Math.max(0, account.totalBytes - own.reduce((sum, file) => sum + file.size, 0)),
    };
  });
  return { ...listing, accounts, files: listing.files.filter((file) => !ids.has(file.id)) };
}

export function withFavorites(listing: Listing, folder: string, keys: readonly string[], on: boolean): Listing {
  const accounts = listing.accounts.map((account) => {
    if (account.folder !== folder) return account;
    const favorites = new Set(account.favorites);
    for (const key of keys) {
      if (on) favorites.add(key);
      else favorites.delete(key);
    }
    return { ...account, favorites: [...favorites] };
  });
  return { ...listing, accounts };
}

/** Records a learned video duration onto a listing entry. Returns the same listing when already known or not listed. */
export function withDuration(listing: Listing, id: string, v: string, seconds: number): Listing {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 60 * 60 * 24) return listing;
  const rounded = Math.max(0.1, Math.round(seconds * 10) / 10);
  const index = listing.files.findIndex((file) => file.id === id && file.v === v);
  if (index < 0) return listing;
  const existing = listing.files[index]!;
  if (existing.duration === rounded) return listing;
  const files = listing.files.slice();
  files[index] = { ...existing, duration: rounded };
  return { ...listing, files };
}

type CompactFile = [
  account: number,
  folder: number,
  filename: string,
  kind: 0 | 1,
  size: number,
  mtime: number,
  width?: number | null,
  height?: number | null,
  duration?: number | null,
  customV?: string | null,
  customId?: string | null,
];

interface CompactListing {
  f: 2;
  version: string;
  fetchedAt: number;
  accounts: OfflineIndexAccount[];
  a: string[];
  d: string[];
  files: CompactFile[];
}

const defaultVersion = (size: number, mtime: number) => `${size.toString(16)}-${mtime.toString(16)}`;

/**
 * Above this many files the whole list is written again. A change is mostly a few files, a video's length or a star, and
 * writing the list for each of those is megabytes made on the thread that draws the app.
 */
export const MOST_CHANGES = 1500;

/** What a listing has that `base`, the one written whole, does not. */
export interface ListingChanges {
  files: OfflineIndexFile[];
  removed: string[];
}

/** Null when so much changed that the list is better written whole. A file that didn't change is the same object in both. */
export function changesSince(base: Listing, next: Listing): ListingChanges | null {
  if (base.files === next.files) return { files: [], removed: [] };
  const left = new Map(base.files.map((file) => [file.id, file]));
  const files: OfflineIndexFile[] = [];
  for (const file of next.files) {
    if (left.get(file.id) !== file) files.push(file);
    left.delete(file.id);
    if (files.length > MOST_CHANGES) return null;
  }
  return files.length + left.size > MOST_CHANGES ? null : { files, removed: [...left.keys()] };
}

/** Names the whole list some changes belong to, as they make no sense on another. */
const stampOf = (listing: Listing) => `${listing.version}|${listing.fetchedAt}|${listing.files.length}`;

export function serializeChanges(base: Listing, next: Listing, changes: ListingChanges): string {
  return JSON.stringify({ on: stampOf(base), removed: changes.removed, now: serializeListing({ ...next, files: changes.files }) });
}

/**
 * The list as it was last: `base` with the changes written since. `base` itself when they are damaged or belong to another
 * list. It is then only older, and the PC sends what came after it.
 */
export function withChanges(base: Listing, text: string | null): Listing {
  if (text === null) return base;
  try {
    const value = JSON.parse(text) as { on?: unknown; removed?: unknown; now?: unknown };
    if (value.on !== stampOf(base) || !Array.isArray(value.removed) || typeof value.now !== "string") return base;
    const now = parseListing(value.now);
    if (!now) return base;
    if (now.files.length === 0 && value.removed.length === 0) return { ...now, files: base.files };
    const byId = new Map(base.files.map((file) => [file.id, file]));
    for (const id of value.removed as string[]) byId.delete(id);
    for (const file of now.files) byId.set(file.id, file);
    return { ...now, files: [...byId.values()] };
  } catch {
    return base;
  }
}

/** True when `id` matches `defaultId(account, folder, filename)` without allocating a concatenated string. */
function isDefaultId(id: string, account: string, folder: string, filename: string): boolean {
  const expectedLength = account.length + 1 + (folder.length > 0 ? folder.length + 1 : 0) + filename.length;
  if (id.length !== expectedLength) return false;
  if (!id.startsWith(account) || id.charCodeAt(account.length) !== 47 /* '/' */) return false;
  if (folder.length === 0) return id.endsWith(filename);
  const folderStart = account.length + 1;
  return id.startsWith(folder, folderStart) && id.charCodeAt(folderStart + folder.length) === 47 && id.endsWith(filename);
}

/** The listing as stored on the phone: account and folder names once, and ids and versions only when they aren't derivable. */
export function serializeListing(listing: Listing): string {
  const accountIndex = new Map<string, number>();
  const folderIndex = new Map<string, number>();
  const a: string[] = [];
  const d: string[] = [];
  const intern = (map: Map<string, number>, list: string[], value: string) => {
    let index = map.get(value);
    if (index === undefined) {
      index = list.length;
      list.push(value);
      map.set(value, index);
    }
    return index;
  };
  const source = listing.files;
  const files = new Array<CompactFile>(source.length);
  for (let i = 0; i < source.length; i++) {
    const file = source[i]!;
    const aIdx = intern(accountIndex, a, file.account);
    const dIdx = intern(folderIndex, d, file.folder);
    const kind: 0 | 1 = file.kind === "video" ? 1 : 0;
    const width = file.width ?? null;
    const height = file.height ?? null;
    const duration = file.duration ?? null;
    const customV = file.v !== defaultVersion(file.size, file.mtime) ? file.v : null;
    const customId = !isDefaultId(file.id, file.account, file.folder, file.filename) ? file.id : null;
    if (customId !== null) {
      files[i] = [aIdx, dIdx, file.filename, kind, file.size, file.mtime, width, height, duration, customV, customId];
    } else if (customV !== null) {
      files[i] = [aIdx, dIdx, file.filename, kind, file.size, file.mtime, width, height, duration, customV];
    } else if (duration !== null) {
      files[i] = [aIdx, dIdx, file.filename, kind, file.size, file.mtime, width, height, duration];
    } else if (height !== null) {
      files[i] = [aIdx, dIdx, file.filename, kind, file.size, file.mtime, width, height];
    } else if (width !== null) {
      files[i] = [aIdx, dIdx, file.filename, kind, file.size, file.mtime, width];
    } else {
      files[i] = [aIdx, dIdx, file.filename, kind, file.size, file.mtime];
    }
  }
  const payload: CompactListing = { f: 2, version: listing.version, fetchedAt: listing.fetchedAt, accounts: listing.accounts, a, d, files };
  return JSON.stringify(payload);
}

function expandFiles(value: CompactListing): OfflineIndexFile[] | null {
  const rows = value.files;
  const len = rows.length;
  const accounts = value.a;
  const folders = value.d;
  const folderCount = folders.length;
  const prefixes = new Array<string | undefined>(accounts.length * folderCount);
  const files = new Array<OfflineIndexFile>(len);
  for (let i = 0; i < len; i++) {
    const row = rows[i];
    if (!Array.isArray(row)) return null;
    const aIdx = row[0];
    const dIdx = row[1];
    const filename = row[2];
    const kind = row[3];
    const size = row[4];
    const mtime = row[5];
    const account = accounts[aIdx];
    const folder = folders[dIdx];
    if (typeof account !== "string" || typeof folder !== "string" || typeof filename !== "string") return null;
    if (typeof size !== "number" || typeof mtime !== "number") return null;
    const prefixIdx = aIdx * folderCount + dIdx;
    let prefix = prefixes[prefixIdx];
    if (prefix === undefined) {
      prefix = folder ? `${account}/${folder}/` : `${account}/`;
      prefixes[prefixIdx] = prefix;
    }
    const id = row.length > 10 && row[10] != null ? row[10] : prefix + filename;
    const v = row.length > 9 && row[9] != null ? row[9] : defaultVersion(size, mtime);
    const mediaKind = kind === 1 ? "video" : "image";
    if (row.length <= 6) {
      files[i] = { id, account, folder, filename, kind: mediaKind, size, mtime, v };
    } else {
      const width = row[6];
      const height = row[7];
      const duration = row[8];
      files[i] =
        duration != null
          ? { id, account, folder, filename, kind: mediaKind, size, mtime, v, ...(width != null ? { width } : {}), ...(height != null ? { height } : {}), duration }
          : width != null && height != null
            ? { id, account, folder, filename, kind: mediaKind, size, mtime, v, width, height }
            : { id, account, folder, filename, kind: mediaKind, size, mtime, v, ...(width != null ? { width } : {}), ...(height != null ? { height } : {}) };
    }
  }
  return files;
}

/** A damaged or outdated file on the phone counts as no listing. Both the compact and the older plain format are read. */
export function parseListing(text: string): Listing | null {
  try {
    const value = JSON.parse(text) as (Partial<Listing> & Partial<CompactListing>) | null;
    if (typeof value?.version !== "string" || !Array.isArray(value.accounts) || !Array.isArray(value.files)) return null;
    if (value.f === 2) {
      if (!Array.isArray(value.a) || !Array.isArray(value.d)) return null;
      const files = expandFiles(value as CompactListing);
      if (!files) return null;
      return { version: value.version, fetchedAt: Number(value.fetchedAt) || 0, accounts: value.accounts, files };
    }
    return { version: value.version, fetchedAt: Number(value.fetchedAt) || 0, accounts: value.accounts, files: value.files as OfflineIndexFile[] };
  } catch {
    return null;
  }
}

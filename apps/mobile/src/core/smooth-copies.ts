/**
 * Which of the PC's smoothed videos are cached on this phone, and what is known of them without asking the PC. The
 * videos themselves are the native side's; this remembers their names, so they can be listed and played while away.
 */
import { offlineRelPath } from "@grabberx/shared/lib/offline";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import type { SmoothItem } from "@grabberx/shared/lib/smooth-cache";

/** What is written down of a cached video. */
export type CachedCopy = Pick<SmoothItem, "id" | "account" | "path" | "version" | "madeWith" | "bytes" | "addedAt">;

export type CopyState = { kind: "none" } | { kind: "caching"; share: number } | { kind: "cached" };

export const NOT_CACHED: CopyState = { kind: "none" };

/** What the cache button of a smoothed video says. */
export const cacheLabel = (state: CopyState): string =>
  state.kind === "cached" ? "Cached" : state.kind === "caching" ? `Caching ${Math.floor(state.share * 100)}%` : "Cache locally";

/** What pressing it does, where there is room to say so. */
export const cacheHint = (state: CopyState): string =>
  state.kind === "cached" ? "Plays without your PC. Tap to remove it from this phone." : state.kind === "caching" ? "Tap to stop." : "Plays without your PC afterwards.";

const isText = (value: unknown): value is string => typeof value === "string";

/** What was written down, without anything that can't be read. */
export function parseCopies(text: string | null): CachedCopy[] {
  let value: unknown;
  try {
    value = JSON.parse(text ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: Partial<CachedCopy> | null) =>
    entry && isText(entry.id) && isText(entry.account) && isText(entry.path) && isText(entry.version) && isText(entry.madeWith)
      ? [
          {
            id: entry.id,
            account: entry.account,
            path: entry.path,
            version: entry.version,
            madeWith: entry.madeWith,
            bytes: typeof entry.bytes === "number" ? entry.bytes : null,
            addedAt: typeof entry.addedAt === "number" ? entry.addedAt : 0,
          },
        ]
      : [],
  );
}

/** `copies` with `copy` in it once, the newest first. */
export const withCopy = (copies: readonly CachedCopy[], copy: CachedCopy): CachedCopy[] => [copy, ...copies.filter(({ id }) => id !== copy.id)];

/** Only those the phone still has: clearing the cache, or Android short of space, takes videos without telling. */
export const stillHeld = (copies: readonly CachedCopy[], keys: readonly string[]): CachedCopy[] => copies.filter(({ id }) => keys.includes(id));

/** As the PC would list it, for the same row and player. */
export const itemOf = (copy: CachedCopy): SmoothItem => ({ ...copy, state: "saved", progress: 1, left: null, note: null });

/** The newest cached smoothed version of a video, as it is now in the library. */
export function copyOfFile(copies: readonly CachedCopy[], file: Pick<OfflineIndexFile, "account" | "folder" | "filename" | "v">): CachedCopy | null {
  const path = offlineRelPath(file.folder, file.filename);
  const account = file.account.toLowerCase();
  return copies.find((copy) => copy.account.toLowerCase() === account && copy.path === path && copy.version === file.v) ?? null;
}

/** What the PC lists, then what is cached here that the PC has deleted since. With the PC away, only what is cached here. */
export function listedItems(library: readonly SmoothItem[] | null, copies: readonly CachedCopy[], away: boolean): SmoothItem[] {
  if (away || !library) return copies.map(itemOf);
  const listed = new Set(library.map(({ id }) => id));
  return [...library, ...copies.filter(({ id }) => !listed.has(id)).map(itemOf)];
}

/**
 * Which of the PC's smoothed videos are cached on this phone, and what is known of them without asking the PC. The
 * videos themselves are the native side's; this remembers their names, so they can be listed and played while away.
 */
import { offlineRelPath } from "@grabberx/shared/lib/offline";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import type { SmoothItem } from "@grabberx/shared/lib/smooth-cache";

/**
 * What is written down of a cached video. `played` marks one kept by itself because it was played (Settings → Motion),
 * under a limit of its own, as opposed to one the person cached on purpose, which stays until they remove it.
 */
export type CachedCopy = Pick<SmoothItem, "id" | "account" | "path" | "version" | "madeWith" | "bytes" | "addedAt"> & { played?: true };

/** `played`: kept for now because it was played, and can still be cached on purpose. */
export type CopyState = { kind: "none" } | { kind: "caching"; share: number } | { kind: "cached" } | { kind: "played" };

export const NOT_CACHED: CopyState = { kind: "none" };

/** What the cache button of a smoothed video says. */
export const cacheLabel = (state: CopyState): string =>
  state.kind === "cached" ? "Cached" : state.kind === "caching" ? `Caching ${Math.floor(state.share * 100)}%` : "Cache locally";

/** What pressing it does, where there is room to say so. */
export const cacheHint = (state: CopyState): string =>
  state.kind === "cached"
    ? "Plays without your PC. Tap to remove it from this phone."
    : state.kind === "caching"
      ? "Tap to stop."
      : state.kind === "played"
        ? "Kept for now with your played smooth videos. Tap to keep it until you remove it."
        : "Plays without your PC afterwards.";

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
            ...(entry.played === true ? { played: true as const } : {}),
          },
        ]
      : [],
  );
}

/** `copy` as one cached on purpose, which is what `withCopy` writes down. */
export function onPurpose(copy: CachedCopy): CachedCopy {
  const { played: _played, ...rest } = copy;
  return rest;
}

/** `copies` with `copy` in it once, cached on purpose, the newest first. Kept on purpose outranks having been played. */
export const withCopy = (copies: readonly CachedCopy[], copy: CachedCopy): CachedCopy[] => [onPurpose(copy), ...copies.filter(({ id }) => id !== copy.id)];

/**
 * `copies` with `copy` in it as one kept because it was played, the newest first. One already written down stays as it
 * is: one cached on purpose never becomes a played one.
 */
export function withPlayed(copies: readonly CachedCopy[], copy: CachedCopy): readonly CachedCopy[] {
  if (copies.some(({ id }) => id === copy.id)) return copies;
  return [{ ...onPurpose(copy), played: true }, ...copies];
}

/**
 * Only those the phone still has: clearing a cache, the played ones' limit, or Android short of space, takes videos
 * without telling. `pinned` are the keys held on purpose, `played` those kept because they were played; one written down
 * as played that the phone now holds on purpose is written down so.
 */
export function stillHeld(copies: readonly CachedCopy[], pinned: readonly string[], played: readonly string[] = []): CachedCopy[] {
  const onHand = new Set(pinned);
  const kept = new Set(played);
  return copies.flatMap((copy) => {
    if (onHand.has(copy.id)) return [copy.played ? onPurpose(copy) : copy];
    return copy.played && kept.has(copy.id) ? [copy] : [];
  });
}

/** How many videos removed by hand are remembered, so they aren't kept again because they were played. */
export const REMOVED_REMEMBERED = 500;

/** What was written down of the videos removed by hand, newest last, without anything that can't be read. */
export function parseRemoved(text: string | null): string[] {
  try {
    const value: unknown = JSON.parse(text ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string").slice(-REMOVED_REMEMBERED) : [];
  } catch {
    return [];
  }
}

/** `removed` with `id` in it once, as the newest, or without it; the oldest go past `REMOVED_REMEMBERED`. */
export function withRemoved(removed: readonly string[], id: string, on: boolean): string[] {
  const rest = removed.filter((entry) => entry !== id);
  return on ? [...rest, id].slice(-REMOVED_REMEMBERED) : rest;
}

/** As the PC would list it, for the same row and player. */
export const itemOf = (copy: CachedCopy): SmoothItem => ({ ...onPurpose(copy), state: "saved", progress: 1, left: null, note: null });

/**
 * The cached smoothed version of a video, as it is now in the library: the newest one cached on purpose, or else the
 * newest one kept because it was played, so what the person chose always plays over what was kept by itself.
 */
export function copyOfFile(copies: readonly CachedCopy[], file: Pick<OfflineIndexFile, "account" | "folder" | "filename" | "v">): CachedCopy | null {
  const path = offlineRelPath(file.folder, file.filename);
  const account = file.account.toLowerCase();
  let played: CachedCopy | null = null;
  for (const copy of copies) {
    if (copy.account.toLowerCase() !== account || copy.path !== path || copy.version !== file.v) continue;
    if (!copy.played) return copy;
    played ??= copy;
  }
  return played;
}

/** What the PC lists, then what is cached here that the PC has deleted since. With the PC away, only what is cached here. */
export function listedItems(library: readonly SmoothItem[] | null, copies: readonly CachedCopy[], away: boolean): SmoothItem[] {
  if (away || !library) return copies.map(itemOf);
  const listed = new Set(library.map(({ id }) => id));
  return [...library, ...copies.filter(({ id }) => !listed.has(id)).map(itemOf)];
}

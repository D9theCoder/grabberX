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
  state.kind === "cached" ? "Cached" : state.kind === "caching" ? `Caching ${Math.floor(state.share * 100)}%` : "Cache on phone";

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

/** Who made a smoothed video: the PC, or this phone, from a video it smoothed itself as it played. */
export type CopySide = "pc" | "phone";

/** Which copy stays when the PC and this phone each have, or would make, one of the same video. */
export type CopyWinner = "pc" | "phone" | "newest";

const PHONE_PREFIX = "phone|";

/** A video as cached copies name it: whose, where, which version. */
export interface CopyFile {
  account: string;
  path: string;
  version: string;
}

export const copyFileOf = (file: Pick<OfflineIndexFile, "account" | "folder" | "filename" | "v">): CopyFile => ({
  account: file.account,
  path: offlineRelPath(file.folder, file.filename),
  version: file.v,
});

/** The name of the copy this phone makes of a video it smoothed itself: one for each version of the video. */
export const phoneCopyId = (file: CopyFile): string => `${PHONE_PREFIX}${file.account.toLowerCase()}|${file.path}|${file.version}`;

/** The PC names its copies by a hash, which never starts so. */
export const sideOf = (id: string): CopySide => (id.startsWith(PHONE_PREFIX) ? "phone" : "pc");

const sameFile = (copy: CopyFile, file: CopyFile) =>
  copy.account.toLowerCase() === file.account.toLowerCase() && copy.path === file.path && copy.version === file.version;

/** Every cached copy of one video, as they are written down: the newest first. */
export const copiesOfFile = (copies: readonly CachedCopy[], file: CopyFile): CachedCopy[] => copies.filter((copy) => sameFile(copy, file));

/** Of copies of one video in the same standing, the one `winner` picks; in a tie the one written down first. */
function pick(candidates: readonly CachedCopy[], winner: CopyWinner): CachedCopy | null {
  if (candidates.length === 0) return null;
  if (winner === "newest") return candidates.reduce((best, copy) => (copy.addedAt > best.addedAt ? copy : best));
  return candidates.find(({ id }) => sideOf(id) === winner) ?? candidates[0]!;
}

/**
 * The cached smoothed version of a video, as it is now in the library: one cached on purpose, or else one kept because
 * it was played, so what the person chose always plays over what was kept by itself. Between two of the same standing
 * (the PC's and this phone's, say), `winner` picks.
 */
export function copyOfFile(
  copies: readonly CachedCopy[],
  file: Pick<OfflineIndexFile, "account" | "folder" | "filename" | "v">,
  winner: CopyWinner = "pc",
): CachedCopy | null {
  const mine = copiesOfFile(copies, copyFileOf(file));
  return pick(mine.filter((copy) => !copy.played), winner) ?? pick(mine.filter((copy) => copy.played), winner);
}

/** Who could smooth a video right now, for `stepsAside`. */
export interface CanSmooth {
  /** The PC can be asked: smooth motion is on, made on the PC, the PC can be reached and the video played. */
  pc: boolean;
  /** This phone smooths it: smooth motion is on, made on this phone, and the video can be played. */
  phone: boolean;
}

/** Who could smooth a video right now, from how smooth motion is set and what can be played. */
export function whoCanSmooth({ canSmooth, smoothOn, madeOnPc, away, hasPlain }: { canSmooth: boolean; smoothOn: boolean; madeOnPc: boolean; away: boolean; hasPlain: boolean }): CanSmooth {
  const on = canSmooth && smoothOn && hasPlain;
  return { pc: on && madeOnPc && !away, phone: on && !madeOnPc };
}

/**
 * Whether the copy cached for a video steps aside, so the side `winner` prefers smooths it instead and its own copy
 * replaces this one: only a copy kept by itself, of the side that loses, while the winning side can smooth the video
 * right now. A copy cached on purpose never steps aside, and neither does any with "Newest".
 */
export function stepsAside(copy: CachedCopy | null, winner: CopyWinner, can: CanSmooth): boolean {
  if (!copy?.played || winner === "newest") return false;
  if (sideOf(copy.id) === winner) return false;
  return winner === "pc" ? can.pc : can.phone;
}

/**
 * Whether this phone keeps its own smoothing of `file`: not when a copy of it is cached on purpose, which always wins,
 * nor when the phone has one already, nor with "Prefer PC" when the PC's is here.
 */
export function phoneCopyWanted(copies: readonly CachedCopy[], file: CopyFile, winner: CopyWinner): boolean {
  const mine = copiesOfFile(copies, file);
  if (mine.some((copy) => !copy.played)) return false;
  if (mine.some(({ id }) => sideOf(id) === "phone")) return false;
  return !(winner === "pc" && mine.length > 0);
}

/**
 * Whether one of the PC's copies, `id`, is kept because it was played: not when another copy of the video is cached on
 * purpose, which always wins, nor with "Prefer phone" when this phone's own copy is here.
 */
export function pcKeepWanted(copies: readonly CachedCopy[], file: CopyFile, id: string, winner: CopyWinner): boolean {
  const others = copiesOfFile(copies, file).filter((copy) => copy.id !== id);
  if (others.some((copy) => !copy.played)) return false;
  return !(winner === "phone" && others.some((copy) => sideOf(copy.id) === "phone"));
}

/**
 * The copies of the same video to remove now that `kept` is here, so a video has one smoothed copy: every one kept by
 * itself when `kept` was cached on purpose; otherwise the ones kept by themselves that it beats: its own side's, and the
 * other side's unless `winner` prefers that side, in which case `kept` itself goes instead, as it lost. Never a copy
 * cached on purpose, which only its owner removes.
 */
export function losersTo(copies: readonly CachedCopy[], kept: CachedCopy, winner: CopyWinner): string[] {
  const others = copiesOfFile(copies, kept).filter((copy) => copy.id !== kept.id && copy.played);
  if (!kept.played) return others.map(({ id }) => id);
  const side = sideOf(kept.id);
  const stronger = others.some(({ id }) => sideOf(id) !== side && sideOf(id) === winner);
  if (stronger) return [kept.id];
  return others.filter(({ id }) => sideOf(id) === side || winner === "newest" || winner === side).map(({ id }) => id);
}

/** What the PC lists, then what is cached here that the PC has deleted since. With the PC away, only what is cached here. */
export function listedItems(library: readonly SmoothItem[] | null, copies: readonly CachedCopy[], away: boolean): SmoothItem[] {
  if (away || !library) return copies.map(itemOf);
  const listed = new Set(library.map(({ id }) => id));
  return [...library, ...copies.filter(({ id }) => !listed.has(id)).map(itemOf)];
}

/**
 * What this phone keeps of the library by itself, apart from the copies the PC plans: files kept by hand, every file of
 * chosen accounts, favorites, and what was opened. Files are kept whole, from the PC or from Google Drive while away,
 * unless a smaller quality was picked for them, which only the PC can make.
 */
import { AT_ONCE_MAX } from "@grabberx/shared/lib/at-once";
import type { MediaKind } from "@grabberx/shared/lib/media-types";
import { OFFLINE_QUALITIES } from "@grabberx/shared/lib/offline";
import type { OfflineIndexFile, OfflineQuality } from "@grabberx/shared/lib/offline";
import { compareNames } from "@grabberx/shared/lib/post-info";

export const KEEP_MEDIA = ["both", "images", "videos"] as const;
export type KeepMedia = (typeof KEEP_MEDIA)[number];

/** The quality photos and videos are kept in. */
export type KeepQuality = Record<MediaKind, OfflineQuality>;

export const ORIGINALS: KeepQuality = { image: "original", video: "original" };

/** An account kept on this phone: all of its files of these kinds, or the newest few. */
export interface KeepAccount {
  media: KeepMedia;
  /** Null for every file. */
  newest: number | null;
  /** Left out for originals. */
  quality?: KeepQuality;
}

export interface KeepPrefs {
  /** Kept by hand, by file id, with when. Never let go of for room. */
  pinned: Record<string, number>;
  /** The quality of those kept by hand in a smaller one, by file id. */
  qualities: Record<string, OfflineQuality>;
  /** What was picked last, which the next question starts from. */
  lastQuality: KeepQuality;
  /** Accounts kept whole, by folder name. */
  accounts: Record<string, KeepAccount>;
  /** Kept because they were opened, by file id, with when last opened. The oldest go first for room. */
  opened: Record<string, number>;
  /** Which opened files are kept: none, or these kinds. */
  autoOpened: "off" | KeepMedia;
  /** The most room opened files take, in MB. */
  openedLimitMB: number;
  /** Favorites are kept too. */
  favorites: boolean;
  /** Files saved at the same time, 1 to `AT_ONCE_MAX`. */
  workers: number;
}

export const DEFAULT_KEEP: KeepPrefs = {
  pinned: {},
  qualities: {},
  lastQuality: ORIGINALS,
  accounts: {},
  opened: {},
  autoOpened: "off",
  openedLimitMB: 2000,
  favorites: false,
  workers: 3,
};

const MB = 1024 * 1024;

function times(value: unknown): Record<string, number> {
  if (typeof value !== "object" || value === null) return {};
  return Object.fromEntries(Object.entries(value).filter(([id, at]) => id.length > 0 && typeof at === "number" && Number.isFinite(at)));
}

const isQuality = (value: unknown): value is OfflineQuality => OFFLINE_QUALITIES.some((quality) => quality === value);

function parseQuality(value: unknown): KeepQuality {
  const { image, video } = (value ?? {}) as { image?: unknown; video?: unknown };
  return { image: isQuality(image) ? image : "original", video: isQuality(video) ? video : "original" };
}

const isWhole = (quality: KeepQuality) => quality.image === "original" && quality.video === "original";

const isMedia = (value: unknown): value is KeepMedia => KEEP_MEDIA.some((media) => media === value);

/** What was saved, with anything missing or not understood at its default. */
export function parseKeep(value: unknown): KeepPrefs {
  const saved = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const accounts: Record<string, KeepAccount> = {};
  if (typeof saved.accounts === "object" && saved.accounts !== null) {
    for (const [folder, rule] of Object.entries(saved.accounts)) {
      const { media, newest, quality } = (rule ?? {}) as { media?: unknown; newest?: unknown; quality?: unknown };
      if (!folder || !isMedia(media)) continue;
      const picked = parseQuality(quality);
      accounts[folder] = {
        media,
        newest: typeof newest === "number" && Number.isInteger(newest) && newest > 0 ? newest : null,
        ...(isWhole(picked) ? {} : { quality: picked }),
      };
    }
  }
  const pinned = times(saved.pinned);
  const qualities = Object.entries(typeof saved.qualities === "object" && saved.qualities !== null ? saved.qualities : {});
  const auto = saved.autoOpened;
  const limit = saved.openedLimitMB;
  const workers = saved.workers;
  return {
    pinned,
    qualities: Object.fromEntries(qualities.filter(([id, quality]) => id in pinned && isQuality(quality))),
    lastQuality: parseQuality(saved.lastQuality),
    accounts,
    opened: times(saved.opened),
    autoOpened: auto === "off" || isMedia(auto) ? auto : DEFAULT_KEEP.autoOpened,
    openedLimitMB: typeof limit === "number" && Number.isInteger(limit) && limit >= 0 ? limit : DEFAULT_KEEP.openedLimitMB,
    favorites: saved.favorites === true,
    workers: typeof workers === "number" && Number.isInteger(workers) && workers >= 1 && workers <= AT_ONCE_MAX ? workers : DEFAULT_KEEP.workers,
  };
}

const wantsKind = (media: KeepMedia, kind: MediaKind) => media === "both" || (media === "images" ? kind === "image" : kind === "video");

export type KeepReason = "pinned" | "favorite" | "account" | "opened";

export interface KeepWanted {
  file: OfflineIndexFile;
  reason: KeepReason;
  /** The original unless a smaller quality was picked. */
  quality?: OfflineQuality;
}

/** Newest first by the post id in the file name, as the PC plans. */
const newestFirst = (a: OfflineIndexFile, b: OfflineIndexFile) => compareNames(b.filename, a.filename) || (a.id < b.id ? -1 : 1);

/**
 * The files to keep, best first: kept by hand, then favorites, then whole accounts, then what was opened, the most
 * recent first. Opened files stop at their limit; `letGo` names those past it, which are forgotten.
 */
export function keepPlan(
  files: readonly OfflineIndexFile[],
  prefs: KeepPrefs,
  isFavorite: (file: OfflineIndexFile) => boolean,
): { wanted: KeepWanted[]; letGo: string[] } {
  const pinnedEntries = Object.entries(prefs.pinned);
  const openedEntries = Object.entries(prefs.opened);
  const byId = pinnedEntries.length > 0 || openedEntries.length > 0 ? new Map(files.map((file) => [file.id, file])) : null;
  const taken = new Set<string>();
  const wanted: KeepWanted[] = [];
  const take = (file: OfflineIndexFile | undefined, reason: KeepReason, quality?: OfflineQuality) => {
    if (!file || taken.has(file.id)) return;
    taken.add(file.id);
    wanted.push(quality && quality !== "original" ? { file, reason, quality } : { file, reason });
  };

  if (byId && pinnedEntries.length > 0) {
    pinnedEntries.sort(([, a], [, b]) => b - a);
    for (const [id] of pinnedEntries) take(byId.get(id), "pinned", prefs.qualities[id]);
  }

  const accountRules = new Map(Object.entries(prefs.accounts).map(([folder, rule]) => [folder.toLowerCase(), rule]));
  if (prefs.favorites || accountRules.size > 0) {
    // Only files a rule or favorite can pick need ordering; sorting tens of thousands with a collator freezes start.
    const candidates: OfflineIndexFile[] = [];
    for (const file of files) {
      if (prefs.favorites && isFavorite(file)) {
        candidates.push(file);
        continue;
      }
      if (accountRules.size > 0) {
        const rule = accountRules.get(file.account.toLowerCase());
        if (rule && wantsKind(rule.media, file.kind)) candidates.push(file);
      }
    }
    candidates.sort(newestFirst);
    if (prefs.favorites) for (const file of candidates) if (isFavorite(file)) take(file, "favorite");
    if (accountRules.size > 0) {
      const counted = new Map<string, number>();
      for (const file of candidates) {
        const key = file.account.toLowerCase();
        const rule = accountRules.get(key);
        if (!rule || !wantsKind(rule.media, file.kind)) continue;
        const count = counted.get(key) ?? 0;
        if (rule.newest !== null && count >= rule.newest) continue;
        counted.set(key, count + 1);
        take(file, "account", rule.quality?.[file.kind]);
      }
    }
  }

  const letGo: string[] = [];
  if (byId && openedEntries.length > 0) {
    let room = prefs.openedLimitMB * MB;
    openedEntries.sort(([, a], [, b]) => b - a);
    for (const [id] of openedEntries) {
      const file = byId.get(id);
      // A file not in the list right now may be back with the next one, so it is neither kept nor forgotten.
      if (!file) continue;
      if (taken.has(id)) continue;
      if (file.size > room) {
        letGo.push(id);
        continue;
      }
      room -= file.size;
      take(file, "opened");
    }
  }
  return { wanted, letGo };
}

/**
 * The files that the choices left after "Clear and stop keeping" (no favorites, accounts or files kept by hand) keep as
 * opened: those noted as opened that fit the opened files' limit, newest first, as `keepPlan` picks them. One noted as
 * opened past that limit isn't among them, so it goes with the rest rather than waiting under Kept files.
 */
export function openedAfterStop(files: readonly OfflineIndexFile[], prefs: KeepPrefs): Set<string> {
  if (Object.keys(prefs.opened).length === 0) return new Set();
  const stopped: KeepPrefs = { ...prefs, pinned: {}, qualities: {}, accounts: {}, favorites: false };
  return new Set(keepPlan(files, stopped, () => false).wanted.flatMap(({ file, reason }) => (reason === "opened" ? [file.id] : [])));
}

/** `prefs` with the file noted as opened, when opened files of its kind are kept; the same object otherwise. */
export function noteOpened(prefs: KeepPrefs, file: Pick<OfflineIndexFile, "id" | "kind">, now: number): KeepPrefs {
  if (prefs.autoOpened === "off" || !wantsKind(prefs.autoOpened, file.kind) || file.id in prefs.pinned) return prefs;
  return { ...prefs, opened: { ...prefs.opened, [file.id]: now } };
}

/** `prefs` with these files kept by hand, or no longer; letting go also forgets that they were opened. */
export function pinFiles(
  prefs: KeepPrefs,
  files: readonly Pick<OfflineIndexFile, "id" | "kind">[],
  on: boolean,
  now: number,
  quality: KeepQuality = ORIGINALS,
): KeepPrefs {
  const pinned = { ...prefs.pinned };
  const qualities = { ...prefs.qualities };
  const opened = { ...prefs.opened };
  for (const { id, kind } of files) {
    delete qualities[id];
    if (on) {
      pinned[id] = now;
      if (quality[kind] !== "original") qualities[id] = quality[kind];
    } else {
      delete pinned[id];
      delete opened[id];
    }
  }
  return { ...prefs, pinned, qualities, opened };
}

/** `prefs` with an account kept whole, or not; null lets it go. */
export function keepAccount(prefs: KeepPrefs, folder: string, rule: KeepAccount | null): KeepPrefs {
  const key = folder.toLowerCase();
  const accounts = Object.fromEntries(Object.entries(prefs.accounts).filter(([name]) => name.toLowerCase() !== key));
  if (!rule) return { ...prefs, accounts };
  const { quality, ...rest } = rule;
  return { ...prefs, accounts: { ...accounts, [folder]: quality && !isWhole(quality) ? { ...rest, quality } : rest } };
}

/** What keeps a file here without anyone keeping it by hand. */
export type KeptBy = "favorite" | "account";

/**
 * Whether the file is kept whole here already, as a favorite or with its whole account, so keeping it by hand would only
 * do it twice, and hold it here once the star is taken off. An account's newest few, or one kept in a smaller quality,
 * leave something to ask for.
 */
export function keptBy(prefs: KeepPrefs, file: Pick<OfflineIndexFile, "id" | "account" | "kind">, isFavorite: (file: Pick<OfflineIndexFile, "id">) => boolean): KeptBy | null {
  if (prefs.favorites && isFavorite(file)) return "favorite";
  const rule = keptAccountOf(prefs, file.account);
  if (!rule || rule.newest !== null || !wantsKind(rule.media, file.kind)) return null;
  return (rule.quality?.[file.kind] ?? "original") === "original" ? "account" : null;
}

/** Sorts what was chosen: files still to be kept, and those kept by hand, which can be let go of. The rest are kept anyway. */
export function keepChoice<T extends { id: string }>(
  chosen: readonly T[],
  pinned: Readonly<Record<string, number>>,
  isKept: (file: T) => boolean,
): { toKeep: T[]; byHand: T[] } {
  return { toKeep: chosen.filter((file) => !(file.id in pinned) && !isKept(file)), byHand: chosen.filter((file) => file.id in pinned) };
}

/** The rule an account is kept by, whatever the case of its name. */
export function keptAccountOf(prefs: KeepPrefs, folder: string): KeepAccount | null {
  const key = folder.toLowerCase();
  return Object.entries(prefs.accounts).find(([name]) => name.toLowerCase() === key)?.[1] ?? null;
}

/**
 * `prefs` once some of `from`'s files went to folders of their own (a split by site): `moved` names each file's old id and
 * its new one, `folders` the new ones. An account kept whole stays whole, in all of its folders. The same object when
 * nothing was kept of them.
 */
export function splitKeep(prefs: KeepPrefs, from: string, moved: ReadonlyMap<string, string>, folders: readonly string[]): KeepPrefs {
  const inNew = <T>(record: Record<string, T>): Record<string, T> =>
    Object.keys(record).some((id) => moved.has(id)) ? Object.fromEntries(Object.entries(record).map(([id, value]) => [moved.get(id) ?? id, value])) : record;
  const [pinned, qualities, opened] = [inNew(prefs.pinned), inNew(prefs.qualities), inNew(prefs.opened)];
  const rule = keptAccountOf(prefs, from);
  if (pinned === prefs.pinned && qualities === prefs.qualities && opened === prefs.opened && !rule) return prefs;
  const next = { ...prefs, pinned, qualities, opened };
  return rule ? folders.reduce((kept, folder) => keepAccount(kept, folder, rule), next) : next;
}

/** An album the PC split by site: the files of `folders` were in `from` before. */
export interface AlbumSplit {
  from: string;
  folders: readonly string[];
}

/** The files a list shows in their new folders, each with the id it had. One whose old id is still listed never moved. */
export function splitMoves(files: readonly OfflineIndexFile[], { from, folders }: AlbumSplit): { file: OfflineIndexFile; oldId: string }[] {
  const target = new Set(folders);
  const stayed = new Set(files.flatMap((file) => (file.account === from ? [file.id] : [])));
  return files.flatMap((file) => {
    if (!target.has(file.account)) return [];
    const oldId = renamedFileId(file.id, file.account, from);
    return stayed.has(oldId) ? [] : [{ file, oldId }];
  });
}

/**
 * Splits the phone still has to follow. What is kept of their files moves with whichever list shows them first, as several
 * reads can be out at once. A list that was asked for before the split was done may show only part of it, so a split is
 * over only once one asked for afterwards has come in.
 */
export class PendingSplits {
  private waiting: AlbumSplit[] = [];

  add(split: AlbumSplit): void {
    this.waiting.push(split);
  }

  /** The splits a list asked for now will show whole. */
  asking(): readonly AlbumSplit[] {
    return [...this.waiting];
  }

  /** What to move for a list that is about to be shown. `asked` is what `asking` said when it was asked for. */
  arrived(files: readonly OfflineIndexFile[], asked: readonly AlbumSplit[]): { split: AlbumSplit; moves: ReturnType<typeof splitMoves> }[] {
    const found = this.waiting.map((split) => ({ split, moves: splitMoves(files, split) })).filter(({ moves }) => moves.length > 0);
    this.waiting = this.waiting.filter((split) => !asked.includes(split));
    return found;
  }

  clear(): void {
    this.waiting = [];
  }
}

/** A file's id once its album is renamed from `from` to `to`: the same id when it isn't in that album. */
export function renamedFileId(id: string, from: string, to: string): string {
  return from !== to && id.startsWith(`${from}/`) ? `${to}${id.slice(from.length)}` : id;
}

function renamedIds<T>(record: Record<string, T>, from: string, to: string): Record<string, T> {
  let changed = false;
  const next: Record<string, T> = {};
  for (const [id, value] of Object.entries(record)) {
    const moved = renamedFileId(id, from, to);
    if (moved !== id) changed = true;
    next[moved] = value;
  }
  return changed ? next : record;
}

/**
 * `prefs` once an album is renamed from `from` to `to`: its files kept by hand or opened, their qualities, and the rule
 * that keeps the account, all move to the new name. The same object when nothing was kept of it.
 */
export function renamedKeep(prefs: KeepPrefs, from: string, to: string): KeepPrefs {
  if (from === to) return prefs;
  const pinned = renamedIds(prefs.pinned, from, to);
  const qualities = renamedIds(prefs.qualities, from, to);
  const opened = renamedIds(prefs.opened, from, to);
  const rule = keptAccountOf(prefs, from);
  const accounts = rule ? keepAccount(prefs, from, null).accounts : prefs.accounts;
  if (pinned === prefs.pinned && qualities === prefs.qualities && opened === prefs.opened && !rule) return prefs;
  const moved = { ...prefs, pinned, qualities, opened, accounts };
  return rule ? keepAccount(moved, to, rule) : moved;
}

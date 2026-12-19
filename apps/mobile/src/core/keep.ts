/**
 * What this phone keeps of the library by itself, as whole originals, apart from the copies the PC plans: files kept by
 * hand, every file of chosen accounts, favorites, and what was opened. It works away from the PC too, from Google Drive.
 */
import type { MediaKind } from "@grabberx/shared/lib/media-types";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { compareNames } from "@grabberx/shared/lib/post-info";

export const KEEP_MEDIA = ["both", "images", "videos"] as const;
export type KeepMedia = (typeof KEEP_MEDIA)[number];

/** An account kept on this phone: all of its files of these kinds, or the newest few. */
export interface KeepAccount {
  media: KeepMedia;
  /** Null for every file. */
  newest: number | null;
}

export interface KeepPrefs {
  /** Kept by hand, by file id, with when. Never let go of for room. */
  pinned: Record<string, number>;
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
  /** Files saved at the same time, 1 to 8. */
  workers: number;
}

export const DEFAULT_KEEP: KeepPrefs = {
  pinned: {},
  accounts: {},
  opened: {},
  autoOpened: "off",
  openedLimitMB: 2000,
  favorites: false,
  workers: 3,
};

export const KEEP_OPENED_LIMITS = [500, 1000, 2000, 5000, 10000, 20000, 50000] as const;

const MB = 1024 * 1024;

function times(value: unknown): Record<string, number> {
  if (typeof value !== "object" || value === null) return {};
  return Object.fromEntries(Object.entries(value).filter(([id, at]) => id.length > 0 && typeof at === "number" && Number.isFinite(at)));
}

const isMedia = (value: unknown): value is KeepMedia => KEEP_MEDIA.some((media) => media === value);

/** What was saved, with anything missing or not understood at its default. */
export function parseKeep(value: unknown): KeepPrefs {
  const saved = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const accounts: Record<string, KeepAccount> = {};
  if (typeof saved.accounts === "object" && saved.accounts !== null) {
    for (const [folder, rule] of Object.entries(saved.accounts)) {
      const { media, newest } = (rule ?? {}) as { media?: unknown; newest?: unknown };
      if (!folder || !isMedia(media)) continue;
      accounts[folder] = { media, newest: typeof newest === "number" && Number.isInteger(newest) && newest > 0 ? newest : null };
    }
  }
  const auto = saved.autoOpened;
  const limit = saved.openedLimitMB;
  const workers = saved.workers;
  return {
    pinned: times(saved.pinned),
    accounts,
    opened: times(saved.opened),
    autoOpened: auto === "off" || isMedia(auto) ? auto : DEFAULT_KEEP.autoOpened,
    openedLimitMB: typeof limit === "number" && Number.isInteger(limit) && limit >= 0 ? limit : DEFAULT_KEEP.openedLimitMB,
    favorites: saved.favorites === true,
    workers: typeof workers === "number" && Number.isInteger(workers) && workers >= 1 && workers <= 8 ? workers : DEFAULT_KEEP.workers,
  };
}

const wantsKind = (media: KeepMedia, kind: MediaKind) => media === "both" || (media === "images" ? kind === "image" : kind === "video");

export type KeepReason = "pinned" | "favorite" | "account" | "opened";

export interface KeepWanted {
  file: OfflineIndexFile;
  reason: KeepReason;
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
  const byId = new Map(files.map((file) => [file.id, file]));
  const taken = new Set<string>();
  const wanted: KeepWanted[] = [];
  const take = (file: OfflineIndexFile | undefined, reason: KeepReason) => {
    if (!file || taken.has(file.id)) return;
    taken.add(file.id);
    wanted.push({ file, reason });
  };

  const recent = (record: Record<string, number>) => Object.entries(record).sort(([, a], [, b]) => b - a);
  for (const [id] of recent(prefs.pinned)) take(byId.get(id), "pinned");

  const accountRules = new Map(Object.entries(prefs.accounts).map(([folder, rule]) => [folder.toLowerCase(), rule]));
  if (prefs.favorites || accountRules.size > 0) {
    const ordered = [...files].sort(newestFirst);
    if (prefs.favorites) for (const file of ordered) if (isFavorite(file)) take(file, "favorite");
    const counted = new Map<string, number>();
    for (const file of ordered) {
      const key = file.account.toLowerCase();
      const rule = accountRules.get(key);
      if (!rule || !wantsKind(rule.media, file.kind)) continue;
      const count = counted.get(key) ?? 0;
      if (rule.newest !== null && count >= rule.newest) continue;
      counted.set(key, count + 1);
      take(file, "account");
    }
  }

  const letGo: string[] = [];
  let room = prefs.openedLimitMB * MB;
  for (const [id] of recent(prefs.opened)) {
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
  return { wanted, letGo };
}

/** `prefs` with the file noted as opened, when opened files of its kind are kept; the same object otherwise. */
export function noteOpened(prefs: KeepPrefs, file: Pick<OfflineIndexFile, "id" | "kind">, now: number): KeepPrefs {
  if (prefs.autoOpened === "off" || !wantsKind(prefs.autoOpened, file.kind) || file.id in prefs.pinned) return prefs;
  return { ...prefs, opened: { ...prefs.opened, [file.id]: now } };
}

/** `prefs` with these files kept by hand, or no longer; letting go also forgets that they were opened. */
export function pinFiles(prefs: KeepPrefs, ids: readonly string[], on: boolean, now: number): KeepPrefs {
  const pinned = { ...prefs.pinned };
  const opened = { ...prefs.opened };
  for (const id of ids) {
    if (on) pinned[id] = now;
    else {
      delete pinned[id];
      delete opened[id];
    }
  }
  return { ...prefs, pinned, opened };
}

/** `prefs` with an account kept whole, or not; null lets it go. */
export function keepAccount(prefs: KeepPrefs, folder: string, rule: KeepAccount | null): KeepPrefs {
  const key = folder.toLowerCase();
  const accounts = Object.fromEntries(Object.entries(prefs.accounts).filter(([name]) => name.toLowerCase() !== key));
  return { ...prefs, accounts: rule ? { ...accounts, [folder]: rule } : accounts };
}

/** The rule an account is kept by, whatever the case of its name. */
export function keptAccountOf(prefs: KeepPrefs, folder: string): KeepAccount | null {
  const key = folder.toLowerCase();
  return Object.entries(prefs.accounts).find(([name]) => name.toLowerCase() === key)?.[1] ?? null;
}

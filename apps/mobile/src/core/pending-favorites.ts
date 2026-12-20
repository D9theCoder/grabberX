/**
 * Favorites changed while the PC couldn't be reached. They are kept apart from the PC's list and laid over it, so no list
 * the PC sends can undo one before it has been sent, and one the PC refuses just stops showing.
 */
import { ApiError } from "./api";
import { withFavorites } from "./listing";
import type { Listing } from "./listing";

export interface PendingFavorite {
  account: string;
  key: string;
  on: boolean;
  /** When it was pressed: of two changes to one post, the later press counts. */
  at: number;
}

/** One entry per post of an account. Never changed in place, so an entry that was sent can be told from a newer one. */
export type PendingFavorites = readonly PendingFavorite[];

export const NO_PENDING: PendingFavorites = [];

export function queueFavorites(pending: PendingFavorites, account: string, keys: readonly string[], on: boolean, at: number): PendingFavorites {
  const newer = new Set(pending.filter((entry) => entry.account === account && entry.at > at).map((entry) => entry.key));
  const changed = [...new Set(keys)].filter((key) => !newer.has(key));
  if (changed.length === 0) return pending;
  return [...dropFavorites(pending, account, changed), ...changed.map((key) => ({ account, key, on, at }))];
}

/** Without the changes to these posts, for one the PC is told of directly. */
export function dropFavorites(pending: PendingFavorites, account: string, keys: readonly string[]): PendingFavorites {
  const gone = new Set(keys);
  const left = pending.filter((entry) => entry.account !== account || !gone.has(entry.key));
  return left.length === pending.length ? pending : left;
}

/** Without exactly these entries. A post changed again since keeps its newer entry. */
export function withoutEntries(pending: PendingFavorites, entries: readonly PendingFavorite[]): PendingFavorites {
  const gone = new Set(entries);
  const left = pending.filter((entry) => !gone.has(entry));
  return left.length === pending.length ? pending : left;
}

interface FavoriteGroup {
  account: string;
  on: boolean;
  entries: PendingFavorite[];
}

export function groupFavorites(pending: PendingFavorites): FavoriteGroup[] {
  const groups: FavoriteGroup[] = [];
  for (const entry of pending) {
    const group = groups.find(({ account, on }) => account === entry.account && on === entry.on);
    if (group) group.entries.push(entry);
    else groups.push({ account: entry.account, on: entry.on, entries: [entry] });
  }
  return groups;
}

/** The list with these changes in it: the same list when there are none. */
export function withPendingFavorites<T extends Listing | null>(listing: T, pending: PendingFavorites): T | Listing {
  if (!listing) return listing;
  return groupFavorites(pending).reduce<Listing>((list, { account, on, entries }) => withFavorites(list, account, entries.map(({ key }) => key), on), listing);
}

/** Whether asking again could never help: this phone may not change favorites, or the PC says the change isn't valid. */
const isRefused = (error: unknown) =>
  error instanceof ApiError && error.kind === "refused" && error.status !== undefined && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;

/**
 * Tells the PC of every change. What is neither `saved` nor `refused` waits for the next time. `save` may say which
 * keys the PC took before it failed, which then count as saved.
 */
export async function sendFavorites(
  pending: PendingFavorites,
  save: (account: string, keys: readonly string[], on: boolean, onSaved: (keys: readonly string[]) => void) => Promise<void>,
): Promise<{ saved: PendingFavorite[]; refused: PendingFavorite[] }> {
  const saved: PendingFavorite[] = [];
  const refused: PendingFavorite[] = [];
  for (const { account, on, entries } of groupFavorites(pending)) {
    const took = new Set<string>();
    try {
      await save(account, entries.map(({ key }) => key), on, (keys) => {
        for (const key of keys) took.add(key);
      });
      saved.push(...entries);
    } catch (error) {
      // Batches the PC took before one failed are on the PC: they show as favorites, not as waiting or refused.
      const done = entries.filter(({ key }) => took.has(key));
      const rest = entries.filter(({ key }) => !took.has(key));
      saved.push(...done);
      if (isRefused(error)) refused.push(...rest);
      // Gone again, or unpaired: the other accounts would only wait for the same answer.
      else if (error instanceof ApiError && error.kind !== "refused") break;
    }
  }
  return { saved, refused };
}

export function parsePendingFavorites(text: string | null): PendingFavorites {
  const value: unknown = JSON.parse(text ?? "[]");
  if (!Array.isArray(value)) return NO_PENDING;
  return value.flatMap((entry: Partial<PendingFavorite> | null) =>
    typeof entry?.account === "string" && typeof entry.key === "string" && typeof entry.on === "boolean"
      ? [{ account: entry.account, key: entry.key, on: entry.on, at: typeof entry.at === "number" ? entry.at : 0 }]
      : [],
  );
}

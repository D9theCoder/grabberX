import "server-only";
import { interestOf, opened, postingRate } from "@/lib/update-pace";
import { folderKey } from "@/lib/update-spec";
import { renamedResults } from "@/server/update-check-store";
import { readPostTimes } from "@/server/archive";
import { changeCheckHistory } from "@/server/check-history";
import type { CheckHistory } from "@/server/check-history";

/** An account whose posts can't be dated is taken to post once a day. */
const UNKNOWN_RATE = 1;

export interface Wanted {
  /** Its posting rate times its interest. */
  wanted: number;
  /** Its posts could be dated. Without that nobody knows that it is quiet, so it is never left out for it. */
  known: boolean;
}

type PostTimes = (mediaRoot: string, folder: string) => Promise<number[]>;

/** How much an account is worth asking, from its saved posts and how often it is opened. */
export async function wantedOf(mediaRoot: string, folder: string, history: CheckHistory, now: number, postTimes: PostTimes = readPostTimes): Promise<Wanted> {
  const rate = postingRate(await postTimes(mediaRoot, folder).catch(() => []), now);
  return { wanted: (rate ?? UNKNOWN_RATE) * interestOf(history.opens?.[folderKey(folder)], now), known: rate !== undefined };
}

/** Someone opened the account, on the PC or on a phone. */
export function countOpen(folder: string, now: number = Date.now()): Promise<void> {
  return changeCheckHistory((history) => {
    const key = folderKey(folder);
    history.opens = { ...history.opens, [key]: opened(history.opens?.[key], now) };
  });
}

/** Drops a deleted folder, so an account downloaded again under its name starts as a new one. */
export function forgetInCheckHistory(folder: string): Promise<void> {
  return changeCheckHistory((history) => {
    delete history.accounts[folderKey(folder)];
    delete history.opens?.[folderKey(folder)];
    if (history.last) history.last.results = history.last.results.filter((result) => folderKey(result.folder) !== folderKey(folder));
  });
}

/** A renamed account keeps when it was checked, what that found and how often it was opened. */
export function renameInCheckHistory(from: string, to: string): Promise<void> {
  const [source, target] = [folderKey(from), folderKey(to)];
  return changeCheckHistory((history) => {
    if (history.last) history.last.results = renamedResults(history.last.results, from, to);
    if (source === target) return;
    for (const kept of [history.accounts, history.opens ?? {}] as Record<string, unknown>[]) {
      delete kept[target];
      if (source in kept) kept[target] = kept[source];
      delete kept[source];
    }
  });
}

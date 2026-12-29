import type { ViewerFile } from "./sections";

/**
 * Quick sort: one file after another, each kept, starred, put in an album or deleted. The files stand in one order that
 * never changes, so how many were decided is also which one is next.
 */
export type Verdict = "keep" | "favorite" | "album" | "delete";

export interface Decision {
  verdict: Verdict;
  /** What Undo has to take back besides: an album's id, or that the star was there before. */
  album?: string;
  starred?: boolean;
}

/** The last few stay open, so Undo finds their posts as they were. */
export const SETTLE_AFTER = 5;

type TriageFile = Pick<ViewerFile, "account" | "postKey">;

/**
 * The posts to mark as seen: those whose files here were all decided, but for the last `open` decisions. A post is one
 * unit of New, so half of one says nothing yet.
 */
export function settledPosts(files: readonly TriageFile[], decided: number, open = SETTLE_AFTER): { account: string; keys: string[] }[] {
  const upTo = Math.max(0, Math.min(files.length, decided - open));
  const idOf = ({ account, postKey }: TriageFile) => `${account}/${postKey}`;
  const waiting = new Set(files.slice(upTo).map(idOf));
  const byAccount = new Map<string, Set<string>>();
  for (const file of files.slice(0, upTo)) {
    if (waiting.has(idOf(file))) continue;
    const own = byAccount.get(file.account);
    if (own) own.add(file.postKey);
    else byAccount.set(file.account, new Set([file.postKey]));
  }
  return [...byAccount].map(([account, keys]) => ({ account, keys: [...keys] }));
}

const WORDS: Record<Verdict, string> = { keep: "kept", favorite: "favorites", album: "to albums", delete: "deleted" };

/** "12 kept, 3 favorites, 4 deleted", in that order and only what happened. */
export function tally(decisions: readonly Decision[]): string {
  return (Object.keys(WORDS) as Verdict[])
    .map((verdict) => ({ verdict, count: decisions.filter((each) => each.verdict === verdict).length }))
    .filter(({ count }) => count > 0)
    .map(({ verdict, count }) => `${count} ${verdict === "favorite" && count === 1 ? "favorite" : verdict === "album" && count === 1 ? "to an album" : WORDS[verdict]}`)
    .join(", ");
}

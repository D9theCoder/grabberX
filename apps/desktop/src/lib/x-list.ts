import type { JobSpec } from "@grabberx/shared/lib/spec";

/**
 * One X List in place of a request per account: the List's timeline holds the newest posts of everyone on it. Pure.
 * A List can leave posts out (replies, or whatever X drops), so "nothing new" from it is believed only for a while.
 */

/** A saved List: its number, from a pasted address or typed. Empty turns it off; null is not a List. */
export function listIdOf(raw: string): string | null {
  const text = raw.trim();
  if (text === "") return "";
  const id = /^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/i\/lists\/(\d{1,25})\/?(?:[?#].*)?$/i.exec(text)?.[1] ?? /^\d{1,25}$/.exec(text)?.[0];
  return id ?? null;
}

/** One file of a post on the List. */
export interface ListFile {
  author: string;
  id: bigint;
  video: boolean;
}

/** What gallery-dl is asked to print for each file. "|" is in no handle, id or extension. */
export const LIST_LINE = "{author[name]}|{tweet_id}|{extension}";

export function parseListLine(line: string): ListFile | null {
  const match = /^([A-Za-z0-9_]{1,15})\|(\d{1,25})\|([A-Za-z0-9]+)$/.exec(line.trim());
  return match ? { author: match[1]!.toLowerCase(), id: BigInt(match[2]!), video: /^(mp4|webm|mov|m4v)$/i.test(match[3]!) } : null;
}

export interface ListSweep {
  files: ListFile[];
  /** Everyone's posts since this time were read. */
  coveredSince: number;
  /** Lower-case handles on the List. */
  members: ReadonlySet<string>;
}

/** Answers from the List are trusted this long after the account itself was last asked. */
export const DIRECT_EVERY_MS = 7 * 24 * 60 * 60_000;

export interface ListQuestion {
  /** The account's update, with its cutoff. */
  spec: JobSpec;
  /** When the account was last known to be up to date, from any source, and from a request of its own. */
  checkedAt?: number;
  directAt?: number;
}

/** New files the List shows for an account: 0 when it shows there are none, null when the account has to be asked. */
export function newOnList(sweep: ListSweep, { spec, checkedAt, directAt }: ListQuestion, now: number): number | null {
  const { sincePostId, retweets, replies } = spec.advanced;
  if (spec.site !== "x" || !sincePostId || retweets || !replies || !sweep.members.has(spec.account.toLowerCase())) return null;
  const cutoff = BigInt(sincePostId);
  const author = spec.account.toLowerCase();
  const wanted = (file: ListFile) => spec.media === "all" || file.video === (spec.media === "videos");
  const found = sweep.files.filter((file) => file.author === author && file.id > cutoff && wanted(file)).length;
  if (found > 0) return found;
  const covered = checkedAt !== undefined && sweep.coveredSince <= checkedAt;
  const trusted = directAt !== undefined && now - directAt < DIRECT_EVERY_MS;
  return covered && trusted ? 0 : null;
}


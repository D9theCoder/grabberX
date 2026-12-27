/** What a download says about its account: whether it was of all of it, and of what. */
import { isOnePostRun } from "./shared-link";
import type { JobSpec } from "./spec";

/** A real run of the account as a whole: not a preview, one post, the newest files or a date window. Of what, is another matter. */
export function isWholeAccountRun(spec: JobSpec): boolean {
  const { simulate, dateFrom, dateTo, advanced } = spec;
  const narrowed = advanced.range !== undefined || dateFrom !== undefined || dateTo !== undefined;
  return !simulate && !isOnePostRun(spec) && !narrowed;
}

export function sameAccount(a: JobSpec, b: JobSpec): boolean {
  if (a.site !== b.site) return false;
  return a.site === "url" ? a.account === b.account : a.account.toLowerCase() === b.account.toLowerCase();
}

/** Whether `spec` takes every kind of file and post that `target` wants. */
export function asksForAllOf(spec: JobSpec, target: JobSpec): boolean {
  if (!sameAccount(spec, target) || (spec.media !== "all" && spec.media !== target.media)) return false;
  const [own, wanted] = [spec.advanced, target.advanced];
  if ([own.filesizeMin, own.filesizeMax].some(Boolean) && (own.filesizeMin !== wanted.filesizeMin || own.filesizeMax !== wanted.filesizeMax)) return false;
  return target.site !== "x" || (!(wanted.retweets && !own.retweets) && !(wanted.replies && !own.replies));
}

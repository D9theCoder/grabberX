import { isTakenLine } from "@grabberx/shared/lib/account-id";
import { isOnePostRun } from "@grabberx/shared/lib/shared-link";
import { siteForUrl } from "@grabberx/shared/lib/sites";
import type { AccountProblem, JobSpec } from "@grabberx/shared/lib/spec";

// Deliberately narrower than classifyError's "notFound": a match pauses the account, so one missing post or file,
// or a problem with the user's own sign-in, must never pass.
const GONE: RegExp[] = [
  // gallery-dl writes "Requested <thing> could not be found"; any other text is the site's own reason ("Suspended User").
  /\bNotFoundError: (?!Requested (?!(?:user|account|profile|blog|artist|creator|channel|author)\b))/,
  /API request failed \('(?:InvalidRequest: (?:Profile not found|Unable to resolve handle)|AccountTakedown|AccountDeactivated)/,
  /(?<!your )\baccount (?:has been |was |is )?(?:suspended|deactivated|deleted|terminated|banned)\b/i,
  /\b(?:taken down|takedown)\b/i,
  /HttpError: '(?:410|451) /,
  // TikTok's profile page, which gallery-dl reads itself: "https://www.tiktok.com/@alice: User account could not be found".
  /^\[tiktok\]\[error\] \S+: User account could not be found/,
];

/** A plain 404 counts only for a site grabberX doesn't know: on X and the others it is often an outdated API address. */
const GONE_PAGE = /HttpError: '404 [^']*' for '(?![^']*(?:\/api\/|graphql))/;

export function isAccountGoneLine(line: string, spec: Pick<JobSpec, "site" | "account">): boolean {
  if (/Authorization|Authentication|AuthRequired/.test(line)) return false;
  if (GONE.some((pattern) => pattern.test(line))) return true;
  return spec.site === "url" && !siteForUrl(spec.account) && GONE_PAGE.test(line);
}

/** A single post that is gone says nothing about its account. */
export function coversWholeAccount(spec: Pick<JobSpec, "site" | "account" | "postId">): boolean {
  return !isOnePostRun(spec);
}

// gallery-dl's own wording: X raises "<name>'s Tweets are protected", Instagram warns "<name>'s posts are private".
const PRIVATE = [/AuthorizationError: \S+'s? Tweets are protected\b/, /'s? posts are private\b/];
// The site's own reason that the account was closed, never a missing handle.
const SUSPENDED = [
  /API request failed \('(?:AccountTakedown|AccountDeactivated)/,
  /(?<!your )\baccount (?:has been |was |is )?(?:suspended|deactivated|deleted|terminated|banned)\b/i,
  /\b(?:taken down|takedown)\b/i,
  /\bSuspended User\b/,
  /HttpError: '(?:410|451) /,
];

/**
 * What a warning or error line says about the account itself, or null. A line that only says the handle wasn't found
 * is "missing": from the outside a rename and a deleted account look the same.
 */
export function accountProblemOf(line: string, spec: Pick<JobSpec, "site" | "account">): AccountProblem | null {
  if (isTakenLine(line)) return "reused";
  if (PRIVATE.some((pattern) => pattern.test(line))) return "private";
  if (!isAccountGoneLine(line, spec)) return null;
  return SUSPENDED.some((pattern) => pattern.test(line)) ? "suspended" : "missing";
}

/** The problem that says most: a closed account over a missing handle over a private one. */
export function worseProblem(a: AccountProblem | undefined, b: AccountProblem): AccountProblem {
  const rank: Record<AccountProblem, number> = { private: 0, missing: 1, suspended: 2, reused: 3 };
  return a !== undefined && rank[a] >= rank[b] ? a : b;
}

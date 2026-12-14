import { isPostLinkRun } from "@grabberx/shared/lib/shared-link";
import { siteForUrl } from "@grabberx/shared/lib/sites";
import type { JobSpec } from "@grabberx/shared/lib/spec";

// Deliberately narrower than classifyError's "notFound": a match pauses the account, so one missing post or file,
// or a problem with the user's own sign-in, must never pass.
const GONE: RegExp[] = [
  // gallery-dl writes "Requested <thing> could not be found"; any other text is the site's own reason ("Suspended User").
  /\bNotFoundError: (?!Requested (?!(?:user|account|profile|blog|artist|creator|channel|author)\b))/,
  /API request failed \('(?:InvalidRequest: (?:Profile not found|Unable to resolve handle)|AccountTakedown|AccountDeactivated)/,
  /(?<!your )\baccount (?:has been |was |is )?(?:suspended|deactivated|deleted|terminated|banned)\b/i,
  /\b(?:taken down|takedown)\b/i,
  /HttpError: '(?:410|451) /,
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
  return spec.postId === undefined && !isPostLinkRun(spec);
}

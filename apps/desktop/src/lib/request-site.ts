import { SITES, siteForUrl } from "@grabberx/shared/lib/sites";
import type { JobSpec } from "@grabberx/shared/lib/spec";

/** The site whose request limit a spec uses up. A pasted link counts for the site it points to. */
export function siteKey(spec: Pick<JobSpec, "site" | "account">): string {
  if (spec.site !== "url") return spec.site;
  const named = siteForUrl(spec.account);
  if (named) return named.id;
  return URL.canParse(spec.account) ? new URL(spec.account).hostname : spec.account;
}

export const siteName = (key: string): string => SITES.find((site) => site.id === key)?.label ?? key;

/** "14:32" on this PC's clock, rounded up: at the minute it names, what was waiting has gone on. */
export function clockTime(at: number): string {
  const date = new Date(Math.ceil(at / 60_000) * 60_000);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** Sites that count requests over a window. Others are only left alone after they said no. */
const COUNTED = new Set(["x", "x:list", "instagram", "pixiv", "reddit"]);
export const countsRequests = (key: string): boolean => COUNTED.has(key);

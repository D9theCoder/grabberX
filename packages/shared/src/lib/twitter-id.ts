import type { JobSpec } from "./spec";
import { SNOWFLAKES, TIKTOK_SHIFT } from "./post-info";
import { isHost } from "./links";

const ZERO = BigInt(0);
/** Default safety margin when deriving a snowflake floor from a run timestamp (clock skew / pagination). */
const SNOWFLAKE_BUFFER_MS = 5 * 60_000;
/** Slack for date cutoffs: posts that show up late, and a PC clock that runs ahead. */
export const DATE_CUTOFF_BUFFER_MS = 2 * 24 * 60 * 60_000;
const DIGITS = /^\d+$/;

/**
 * Sites whose listing runs newest first, so an update can stop at the first post it has: at a post id from the
 * archive, or for Bluesky and Reddit, whose keys hold none, at a Unix time in seconds.
 */
export type CutoffSite = "x" | "instagram" | "fapello" | "pixiv" | "tiktok" | "bluesky" | "reddit";

export const isDateCutoff = (site: CutoffSite | null): boolean => site === "bluesky" || site === "reddit";

/** Highest post IDs already stored in a folder's gallery-dl archive, kept separate per site. */
export interface ArchiveTip {
  /** X: highest tweet_id among the account's own posts (retweet_id = 0). */
  tweetId?: string;
  /** X: highest timeline id across all stored X posts, using retweet_id when present. */
  timelineId?: string;
  instagramId?: string;
  fapelloId?: string;
  pixivId?: string;
  tiktokId?: string;
}

export function parseTwitterArchiveEntry(entry: string): { tweetId: bigint; retweetId: bigint } | null {
  const match = /^twitter(\d+)_(\d+)_\d+$/.exec(entry);
  return match ? { tweetId: BigInt(match[1]!), retweetId: BigInt(match[2]!) } : null;
}

const NEWEST_FIRST: ReadonlyArray<[CutoffSite, string[], (url: URL) => boolean]> = [
  // Likes, bookmarks and reposts are ordered by when they were saved, not posted: an old post there can be new.
  ["x", ["x.com", "twitter.com"], (url) => !/\/(likes|bookmarks)\/?$/.test(url.pathname)],
  ["instagram", ["instagram.com"], () => true],
  ["fapello", ["fapello.com"], () => true],
  ["pixiv", ["pixiv.net"], () => true],
  ["tiktok", ["tiktok.com"], (url) => /^\/@[^/]+(\/posts)?\/?$/.test(url.pathname)],
  ["bluesky", ["bsky.app"], (url) => /^\/profile\/[^/]+(\/(media|posts|video|images|replies))?\/?$/.test(url.pathname)],
  [
    "reddit",
    ["reddit.com"],
    (url) => (url.searchParams.get("sort") ?? "new") === "new" && /^\/(u|user)\/[^/]+(\/submitted)?\/?$/.test(url.pathname),
  ],
];

export function cutoffSiteOf(spec: Pick<JobSpec, "site" | "account">): CutoffSite | null {
  if (spec.site !== "url") return spec.site;
  let url: URL;
  try {
    url = new URL(spec.account.trim());
  } catch {
    return null;
  }
  const rule = NEWEST_FIRST.find(([, hosts]) => isHost(url.hostname.toLowerCase(), ...hosts));
  return rule && rule[2](url) ? rule[0] : null;
}

// X is handled apart, since a retweet has two ids.
const ARCHIVE_KEYS: ReadonlyArray<[keyof ArchiveTip, RegExp]> = [
  ["instagramId", /^instagram(\d+)$/],
  ["fapelloId", /^fapello(?:photo|video)_.+_(\d+)$/],
  ["pixivId", /^pixiv(\d+)(?:_|\.)/],
  // The avatar is stored under the user's id, which is older than any of their posts, so it never wins.
  ["tiktokId", /^tiktok(\d+)_\d+_/],
];

/** The newest stored ids per site. BigInt: snowflakes exceed Number.MAX_SAFE_INTEGER and don't sort as text. */
export function archiveTipFromEntries(entries: Iterable<string>): ArchiveTip | undefined {
  const highest = new Map<keyof ArchiveTip, bigint>();
  const keep = (key: keyof ArchiveTip, id: bigint) => {
    const held = highest.get(key);
    if (held === undefined || id > held) highest.set(key, id);
  };

  for (const entry of entries) {
    const tweet = parseTwitterArchiveEntry(entry);
    if (tweet) {
      const { tweetId, retweetId } = tweet;
      if (retweetId === ZERO) keep("tweetId", tweetId);
      keep("timelineId", retweetId > tweetId ? retweetId : tweetId);
      continue;
    }
    for (const [key, pattern] of ARCHIVE_KEYS) {
      const id = pattern.exec(entry)?.[1];
      if (!id) continue;
      keep(key, BigInt(id));
      break;
    }
  }

  if (highest.size === 0) return undefined;
  return Object.fromEntries([...highest].map(([key, id]) => [key, id.toString()]));
}

/** The newest posts whose pace is worth knowing. */
const PACE_POSTS = 200;

/**
 * When the account's newest stored posts were made (ms), newest first, from the sites whose ids carry the time. One
 * site only, the one with the most: a folder holding two would look twice as busy. X's reposts are left out.
 */
export function postTimesFromEntries(entries: Iterable<string>): number[] {
  const ids = { x: new Set<bigint>(), instagram: new Set<bigint>(), tiktok: new Set<bigint>() };
  for (const entry of entries) {
    const tweet = parseTwitterArchiveEntry(entry);
    if (tweet) {
      if (tweet.retweetId === ZERO) ids.x.add(tweet.tweetId);
      continue;
    }
    const instagram = /^instagram(\d+)$/.exec(entry)?.[1];
    const tiktok = instagram ? undefined : /^tiktok(\d+)_\d+_/.exec(entry)?.[1];
    if (instagram) ids.instagram.add(BigInt(instagram));
    else if (tiktok) ids.tiktok.add(BigInt(tiktok));
  }
  const [site, found] = Object.entries(ids).reduce((most, next) => (next[1].size > most[1].size ? next : most));
  const timeOf = (id: bigint) => {
    if (site === "tiktok") return Number(id >> TIKTOK_SHIFT) * 1000;
    const { epoch, shift } = SNOWFLAKES[site as "x" | "instagram"];
    return Number((id >> shift) + epoch);
  };
  return [...found].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0)).slice(0, PACE_POSTS).map(timeOf);
}

/** The cutoff a spec stops at: a post id, or for a date site a Unix time (older records keep it in `sincePostId`). */
export function cutoffOf(spec: Pick<JobSpec, "site" | "account" | "advanced">): string | undefined {
  const { sincePostId, sinceTime } = spec.advanced;
  return isDateCutoff(cutoffSiteOf(spec)) ? (sinceTime ?? sincePostId) : sincePostId;
}

/** The setting that carries `cutoff` for this spec's site. */
export function cutoffSetting(
  spec: Pick<JobSpec, "site" | "account">,
  cutoff: string,
): { sincePostId: string } | { sinceTime: string } {
  return isDateCutoff(cutoffSiteOf(spec)) ? { sinceTime: cutoff } : { sincePostId: cutoff };
}

const TIP_KEYS: Partial<Record<CutoffSite, keyof ArchiveTip>> = {
  x: "tweetId",
  instagram: "instagramId",
  fapello: "fapelloId",
  pixiv: "pixivId",
  tiktok: "tiktokId",
};

/** Picks the relevant stored post ID from `tip` for `spec`. */
export function tipForSpec(
  spec: Pick<JobSpec, "site" | "account" | "advanced">,
  tip: ArchiveTip | undefined,
): string | undefined {
  const site = cutoffSiteOf(spec);
  if (!tip || !site) return undefined;
  if (site === "x" && spec.advanced.retweets) return tip.timelineId;
  const key = TIP_KEYS[site];
  return key ? tip[key] : undefined;
}

/** Flags that stop at the post level, before `--filter` drops the other media type. */
export function postFilterFlagsFor(site: CutoffSite, sincePostId: string): string[] {
  // It goes into a Python expression that gallery-dl evaluates.
  if (!DIGITS.test(sincePostId)) throw new Error("A download cutoff must be digits.");
  const afterDate = `date > datetime(1970, 1, 1) + timedelta(seconds=${sincePostId})`;
  const goOn: Record<CutoffSite, string> = {
    x: `int(retweet_id or tweet_id) > ${sincePostId} or abort()`,
    // Skip pinned posts at the top of an Instagram profile instead of aborting on them, and use
    // abort() (not terminate()) so separate profile tabs (e.g. posts and reels) each check new items.
    instagram: `locals().get('pinned') or int(locals().get('post_id') or media_id) > ${sincePostId} or abort()`,
    // Fapello spawns one child post extractor per post, so terminate() stops both child and parent.
    fapello: `int(id) > ${sincePostId} or terminate()`,
    pixiv: `int(id) > ${sincePostId} or abort()`,
    // grabberX's own reader chooses the posts itself (`tiktokStep`). Without it gallery-dl lists them all, and opens each
    // post's page before it can check the archive, so stopping here is what saves the time. A post that was planned ahead
    // has the number of the day it was uploaded, and is listed by the day it came out.
    tiktok:
      `locals().get('gx_chosen') or locals().get('type') == 'avatar' or locals().get('isPinnedItem') or int(id) > ${sincePostId} ` +
      `or int(locals().get('createTime') or 0) > ${BigInt(sincePostId) >> TIKTOK_SHIFT} or abort()`,
    bluesky: `${afterDate} or abort()`,
    reddit: `locals().get('pinned') or locals().get('stickied') or ${afterDate} or abort()`,
  };
  return [...(site === "x" ? ["-o", "extractor.twitter.pinned=false"] : []), "--post-filter", goOn[site]];
}

/** A snowflake floor for a time, `bufferMs` early for clock skew: the fallback where a run has no `newestPostId`. */
export function snowflakeIdFromIso(
  isoDate: string,
  bufferMs: number = SNOWFLAKE_BUFFER_MS,
  site: "x" | "instagram" = "x",
): string | undefined {
  const parsed = Date.parse(isoDate);
  if (Number.isNaN(parsed)) return undefined;
  const { epoch, shift } = SNOWFLAKES[site];
  const elapsed = BigInt(Math.floor(parsed - Math.max(0, bufferMs))) - epoch;
  return elapsed > ZERO ? (elapsed << shift).toString() : undefined;
}

/** The cutoff that matches a run's start time, for the sites whose ids or posts carry their creation time. */
export function checkpointFromIso(
  site: CutoffSite,
  isoDate: string,
  bufferMs: number = SNOWFLAKE_BUFFER_MS,
): string | undefined {
  if (site === "x" || site === "instagram") return snowflakeIdFromIso(isoDate, bufferMs, site);
  if (site !== "tiktok" && !isDateCutoff(site)) return undefined;
  const parsed = Date.parse(isoDate);
  if (Number.isNaN(parsed)) return undefined;
  const slack = isDateCutoff(site) ? Math.max(bufferMs, DATE_CUTOFF_BUFFER_MS) : bufferMs;
  const seconds = BigInt(Math.floor((parsed - slack) / 1000));
  if (seconds <= ZERO) return undefined;
  return (site === "tiktok" ? seconds << TIKTOK_SHIFT : seconds).toString();
}

/** Returns the smaller (older) of two numeric post ID strings, or whichever one is valid. */
export function minPostId(a: string | undefined, b: string | undefined): string | undefined {
  const ids = [a, b].flatMap((id) => (id && DIGITS.test(id) ? [BigInt(id)] : []));
  return ids.length > 0 ? ids.reduce((x, y) => (y < x ? y : x)).toString() : undefined;
}

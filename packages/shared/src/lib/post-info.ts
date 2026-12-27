import type { SiteId } from "./spec";

const POST_ID = /^(\d{5,25})_\d+\./;
const PIXIV_NAME = /^(\d{4,12})(?:_p\d+|_\d+)?\./;

/** Filenames are `{tweet_id}_{n}.{ext}`; the id is everything before the first underscore. */
export function postIdOf(name: string): string | null {
  return POST_ID.exec(name)?.[1] ?? null;
}

// BigInt constants are made once: a big account parses tens of thousands of names per render.
/** Post ids are snowflakes: the top bits are milliseconds since a fixed epoch. */
export const SNOWFLAKES = {
  x: { epoch: BigInt("1288834974657"), shift: BigInt(22) },
  instagram: { epoch: BigInt("1314220021721"), shift: BigInt(23) },
};
/** A TikTok id carries its creation time in Unix seconds above this many bits. */
export const TIKTOK_SHIFT = BigInt(32);

/**
 * What `grabberx_tiktok.py` writes into an account's archive for a post that couldn't be downloaded, for its photos and its
 * videos: it was tried once, at `at` (ms), by someone who wasn't signed in. No newest post is read from them. One that
 * `known`, the archive's entries, speak of already keeps its count of tries.
 */
export function missedPostEntries(id: string, at: number, known: readonly string[] = []): string[] {
  return ["images", "videos"]
    .map((kind) => `tiktokmissed_${id}_${kind}_`)
    .filter((start) => !known.some((entry) => entry.startsWith(start)))
    .map((start) => `${start}1_${Math.floor(at / 1000)}_0`);
}

/**
 * The newest post that reader found in the list, saved or not. A download that ends well leaves nothing out up to there. With an
 * empty list it is the point the update stopped at, or 0: that download says nothing of the account.
 */
export const newestListedIn = (line: string): string | undefined => /^(?:\[\d+\/\d+\] )?\[grabberX\]\[info\] The newest post is (0|[1-9]\d{17,18})$/.exec(line.trim())?.[1];

/** That reader got to the end of what it had to look at, and noted down every post that failed on the way. */
export const isListEnd = (line: string): boolean => /^(?:\[\d+\/\d+\] )?\[grabberX\]\[info\] Every post was looked at$/.test(line.trim());

/** The posts that reader says it couldn't download, from a run's log. */
export function missedPostsInLog(log: string): string[] {
  const ids = [...log.matchAll(/^\[grabberX\]\[info\] Posts to try again: ([\d ]+)$/gm)].flatMap((match) => match[1]!.trim().split(/ +/));
  return [...new Set(ids)].filter((id) => /^[1-9]\d{17,18}$/.test(id));
}
const MS_PER_SECOND = BigInt(1000);
const DAY_MS = 24 * 3600_000;

export interface PostInfo {
  id: string;
  date: Date | null;
  /** Absent where the file name alone can't give a link. */
  url?: string;
  label?: string;
}

/** Lightweight id + epoch-ms result for tight grouping/cover loops without Date or URL string allocations. */
export interface PostStamp {
  id: string;
  postedAt: number | null;
}

// gallery-dl names an Instagram file `<media id>.<ext>`, or `<post id>_<media id>.<ext>` inside a carousel.
const INSTAGRAM_NAME = /^(\d{17,20})(?:_\d{17,20})?\./;
const INSTAGRAM_CAROUSEL_NAME = /^(\d{17,20})_\d{17,20}\./;
// TikTok: `<post id> <title>.<ext>`, and `<post id>_<n> <title>.<ext>` for a photo post.
const TIKTOK_NAME = /^(\d{19})(?:_\d{1,3})? /;

const INSTAGRAM_FIRST_MS = Date.UTC(2010, 0, 1);
const TIKTOK_FIRST_MS = Date.UTC(2016, 0, 1);
const X_MIN_MS = Date.UTC(2006, 0, 1);
const X_MAX_MS = Date.UTC(2101, 0, 1);

/** The timestamp inside an id, unless it is one no real post could have: then the number was not that kind of id. */
function datedStamp(id: string | undefined, msOf: (id: bigint) => bigint, firstMs: number, maxMs: number): PostStamp | null {
  if (!id) return null;
  const ms = Number(msOf(BigInt(id)));
  return ms >= firstMs && ms <= maxMs ? { id, postedAt: ms } : null;
}

const instagramStamp = (name: string, pattern: RegExp, maxMs: number): PostStamp | null => {
  const { epoch, shift } = SNOWFLAKES.instagram;
  return datedStamp(pattern.exec(name)?.[1], (id) => (id >> shift) + epoch, INSTAGRAM_FIRST_MS, maxMs);
};

const tiktokStamp = (name: string, maxMs: number): PostStamp | null =>
  datedStamp(TIKTOK_NAME.exec(name)?.[1], (id) => (id >> TIKTOK_SHIFT) * MS_PER_SECOND, TIKTOK_FIRST_MS, maxMs);

function xMs(id: string): number | null {
  const ms = Number((BigInt(id) >> SNOWFLAKES.x.shift) + SNOWFLAKES.x.epoch);
  return Number.isFinite(ms) && ms >= X_MIN_MS && ms < X_MAX_MS ? ms : null;
}

/**
 * Extracts only the post id and epoch-ms timestamp without allocating a `Date` or URL strings.
 * Pass a hoisted `now` inside large loops to avoid calling `Date.now()` per file.
 */
export function postStampOf(name: string, site?: SiteId, now = Date.now()): PostStamp | null {
  if (site === "pixiv") {
    const id = PIXIV_NAME.exec(name)?.[1];
    return id ? { id, postedAt: null } : null;
  }
  const maxMs = now + DAY_MS;
  if (site === "instagram") return instagramStamp(name, INSTAGRAM_NAME, maxMs);
  if (site === "tiktok" || site === "url") return tiktokStamp(name, maxMs);
  if (site && site !== "x") return null;
  if (!site) {
    const other = instagramStamp(name, INSTAGRAM_CAROUSEL_NAME, maxMs) ?? tiktokStamp(name, maxMs);
    if (other) return other;
  }
  const id = postIdOf(name);
  // A folder of unknown site (imported) needs a plausible Twitter id (15+ digits) and a date not far in the future,
  // so short Pixiv or Fapello ids aren't read as 2010 X posts.
  if (!id || (!site && id.length < 15)) return null;
  const ms = xMs(id);
  if (!site && (ms === null || ms > maxMs)) return null;
  return { id, postedAt: ms };
}

/**
 * Extracts post metadata only when the filename matches the account's site, avoiding bogus X Snowflake
 * dates and dead x.com links on Instagram, Pixiv, Reddit, Bluesky, or custom URL downloads.
 */
export function postInfoOf(name: string, site?: SiteId): PostInfo | null {
  const now = Date.now();
  const maxMs = now + DAY_MS;
  if (site === "pixiv") {
    const id = PIXIV_NAME.exec(name)?.[1];
    return id ? { id, date: null, url: `https://www.pixiv.net/artworks/${id}`, label: "Open on Pixiv" } : null;
  }
  if (site === "instagram") {
    const stamp = instagramStamp(name, INSTAGRAM_NAME, maxMs);
    return stamp && { id: stamp.id, date: stamp.postedAt !== null ? new Date(stamp.postedAt) : null };
  }
  if (site === "tiktok") {
    const stamp = tiktokStamp(name, maxMs);
    // TikTok finds a post by its number, whoever's name stands before it.
    return stamp && { id: stamp.id, date: stamp.postedAt !== null ? new Date(stamp.postedAt) : null, url: `https://www.tiktok.com/@/video/${stamp.id}`, label: "Open on TikTok" };
  }
  // TikTok videos in the folder of a pasted link, and what a PC from before TikTok was a site says of its accounts.
  if (site === "url") {
    const stamp = tiktokStamp(name, maxMs);
    return stamp && { id: stamp.id, date: stamp.postedAt !== null ? new Date(stamp.postedAt) : null };
  }
  if (site && site !== "x") return null;
  if (!site) {
    const other = instagramStamp(name, INSTAGRAM_CAROUSEL_NAME, maxMs) ?? tiktokStamp(name, maxMs);
    if (other) return { id: other.id, date: other.postedAt !== null ? new Date(other.postedAt) : null };
  }
  const id = postIdOf(name);
  if (!id || (!site && id.length < 15)) return null;
  const ms = xMs(id);
  if (!site && (ms === null || ms > maxMs)) return null;
  return { id, date: ms !== null ? new Date(ms) : null, url: `https://x.com/i/status/${id}`, label: "Open on X" };
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

// `localeCompare` with options builds a collator on every call, which made sorting 20,000 names take a second.
const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true });

export function compareNames(a: string, b: string): number {
  return NAME_COLLATOR.compare(a, b);
}

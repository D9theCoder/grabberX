import type { SiteId } from "./spec";

/** Filenames are `{tweet_id}_{n}.{ext}`; the id is everything before the first underscore. */
export function postIdOf(name: string): string | null {
  return /^(\d{5,25})_\d+\./.exec(name)?.[1] ?? null;
}

// BigInt constants are made once: a big account parses tens of thousands of names per render.
/** Post ids are snowflakes: the top bits are milliseconds since a fixed epoch. */
export const SNOWFLAKES = {
  x: { epoch: BigInt("1288834974657"), shift: BigInt(22) },
  instagram: { epoch: BigInt("1314220021721"), shift: BigInt(23) },
};
/** A TikTok id carries its creation time in Unix seconds above this many bits. */
export const TIKTOK_SHIFT = BigInt(32);
const MS_PER_SECOND = BigInt(1000);
const DAY_MS = 24 * 3600_000;

export interface PostInfo {
  id: string;
  date: Date | null;
  /** Absent where the file name alone can't give a link. */
  url?: string;
  label?: string;
}

// gallery-dl names an Instagram file `<media id>.<ext>`, or `<post id>_<media id>.<ext>` inside a carousel.
const INSTAGRAM_NAME = /^(\d{17,20})(?:_\d{17,20})?\./;
const INSTAGRAM_CAROUSEL_NAME = /^(\d{17,20})_\d{17,20}\./;
// TikTok: `<post id> <title>.<ext>`, and `<post id>_<n> <title>.<ext>` for a photo post.
const TIKTOK_NAME = /^(\d{19})(?:_\d{1,3})? /;

const INSTAGRAM_FIRST_MS = Date.UTC(2010, 0, 1);
const TIKTOK_FIRST_MS = Date.UTC(2016, 0, 1);

/** The date inside an id, unless it is one no real post could have: then the number was not that kind of id. */
function datedPost(id: string | undefined, msOf: (id: bigint) => bigint, firstMs: number): PostInfo | null {
  if (!id) return null;
  const ms = Number(msOf(BigInt(id)));
  return ms >= firstMs && ms <= Date.now() + DAY_MS ? { id, date: new Date(ms) } : null;
}

const instagramPost = (name: string, pattern: RegExp) => {
  const { epoch, shift } = SNOWFLAKES.instagram;
  return datedPost(pattern.exec(name)?.[1], (id) => (id >> shift) + epoch, INSTAGRAM_FIRST_MS);
};

const tiktokPost = (name: string) =>
  datedPost(TIKTOK_NAME.exec(name)?.[1], (id) => (id >> TIKTOK_SHIFT) * MS_PER_SECOND, TIKTOK_FIRST_MS);

function xDate(id: string): Date | null {
  const date = new Date(Number((BigInt(id) >> SNOWFLAKES.x.shift) + SNOWFLAKES.x.epoch));
  const year = date.getFullYear();
  return Number.isNaN(year) || year < 2006 || year > 2100 ? null : date;
}

/**
 * Extracts post metadata only when the filename matches the account's site, avoiding bogus X Snowflake
 * dates and dead x.com links on Instagram, Pixiv, Reddit, Bluesky, or custom URL downloads.
 */
export function postInfoOf(name: string, site?: SiteId): PostInfo | null {
  if (site === "pixiv") {
    const id = /^(\d{4,12})(?:_p\d+|_\d+)?\./.exec(name)?.[1];
    return id ? { id, date: null, url: `https://www.pixiv.net/artworks/${id}`, label: "Open on Pixiv" } : null;
  }
  if (site === "instagram") return instagramPost(name, INSTAGRAM_NAME);
  if (site === "tiktok") {
    const post = tiktokPost(name);
    // TikTok finds a post by its number, whoever's name stands before it.
    return post && { ...post, url: `https://www.tiktok.com/@/video/${post.id}`, label: "Open on TikTok" };
  }
  // TikTok videos in the folder of a pasted link, and what a PC from before TikTok was a site says of its accounts.
  if (site === "url") return tiktokPost(name);
  if (site && site !== "x") return null;
  if (!site) {
    const other = instagramPost(name, INSTAGRAM_CAROUSEL_NAME) ?? tiktokPost(name);
    if (other) return other;
  }
  const id = postIdOf(name);
  // A folder of unknown site (imported) needs a plausible Twitter id (15+ digits) and a date not far in the future,
  // so short Pixiv or Fapello ids aren't read as 2010 X posts.
  if (!id || (!site && id.length < 15)) return null;
  const date = xDate(id);
  if (!site && (!date || date.getTime() > Date.now() + DAY_MS)) return null;
  return { id, date, url: `https://x.com/i/status/${id}`, label: "Open on X" };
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

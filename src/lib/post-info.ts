import type { SiteId } from "@/lib/spec";

/** Filenames are `{tweet_id}_{n}.{ext}`; the id is everything before the first underscore. */
export function postIdOf(name: string): string | null {
  const match = /^(\d{5,25})_\d+\./.exec(name);
  return match?.[1] ?? null;
}

// BigInt constants are made once: a big account parses tens of thousands of names per render.
const SNOWFLAKE_EPOCH_MS = BigInt("1288834974657");
const SNOWFLAKE_SHIFT = BigInt(22);
const INSTAGRAM_SHIFT = BigInt(23);
const TIKTOK_SHIFT = BigInt(32);
const MS_PER_SECOND = BigInt(1000);
const DAY_MS = 24 * 3600_000;

/** Post ids are snowflakes: the top bits are milliseconds since a fixed epoch. */
export function postDateOf(id: string): Date | null {
  try {
    const date = new Date(Number((BigInt(id) >> SNOWFLAKE_SHIFT) + SNOWFLAKE_EPOCH_MS));
    const year = date.getFullYear();
    return Number.isNaN(year) || year < 2006 || year > 2100 ? null : date;
  } catch {
    return null;
  }
}

export function postUrlOf(id: string): string {
  return `https://x.com/i/status/${id}`;
}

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
const INSTAGRAM_EPOCH_MS = BigInt("1314220021721");
// TikTok: `<post id> <title>.<ext>`, and `<post id>_<n> <title>.<ext>` for a photo post.
const TIKTOK_NAME = /^(\d{19})(?:_\d{1,3})? /;

const INSTAGRAM_FIRST_MS = Date.UTC(2010, 0, 1);
const TIKTOK_FIRST_MS = Date.UTC(2016, 0, 1);

/** The date inside an id, unless it is one no real post could have: then the number was not that kind of id. */
function decodedDate(value: bigint, firstMs: number): Date | null {
  const ms = Number(value);
  return ms >= firstMs && ms <= Date.now() + DAY_MS ? new Date(ms) : null;
}

function instagramInfo(name: string, pattern: RegExp): PostInfo | null {
  const id = pattern.exec(name)?.[1];
  if (!id) return null;
  const date = decodedDate((BigInt(id) >> INSTAGRAM_SHIFT) + INSTAGRAM_EPOCH_MS, INSTAGRAM_FIRST_MS);
  return date ? { id, date } : null;
}

function tiktokInfo(name: string): PostInfo | null {
  const id = TIKTOK_NAME.exec(name)?.[1];
  if (!id) return null;
  // The top 32 bits are seconds since 1970.
  const date = decodedDate((BigInt(id) >> TIKTOK_SHIFT) * MS_PER_SECOND, TIKTOK_FIRST_MS);
  return date ? { id, date } : null;
}

/**
 * Extracts post metadata only when the filename matches the account's site, avoiding bogus X Snowflake
 * dates and dead x.com links on Instagram, Pixiv, Reddit, Bluesky, or custom URL downloads.
 */
export function postInfoOf(name: string, site?: SiteId): PostInfo | null {
  if (site === "pixiv") {
    const match = /^(\d{4,12})(?:_p\d+|_\d+)?\./.exec(name);
    const id = match?.[1];
    return id ? { id, date: null, url: `https://www.pixiv.net/artworks/${id}`, label: "Open on Pixiv" } : null;
  }
  if (site === "instagram") return instagramInfo(name, INSTAGRAM_NAME);
  // TikTok accounts come from a pasted link, so their site is only "url".
  if (site === "url") return tiktokInfo(name);
  if (site && site !== "x") return null;
  if (!site) {
    const other = instagramInfo(name, INSTAGRAM_CAROUSEL_NAME) ?? tiktokInfo(name);
    if (other) return other;
  }
  const id = postIdOf(name);
  if (!id) return null;
  // When site is unknown (imported folder), require a plausible Twitter Snowflake length (>= 15 digits)
  // and a date not far in the future so short Pixiv/Fapello IDs aren't decoded as 2010 X tweets.
  if (!site && id.length < 15) return null;
  const date = postDateOf(id);
  if (!site && (!date || date.getTime() > Date.now() + DAY_MS)) return null;
  return { id, date, url: postUrlOf(id), label: "Open on X" };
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

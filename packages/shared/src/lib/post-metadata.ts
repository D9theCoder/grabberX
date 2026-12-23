/**
 * What a post's own metadata says about it: its text, when it was posted and where it is. gallery-dl writes this
 * beside a file (`<file>.json`) when **Save metadata** is on. Only fields that describe the post are read, and a link
 * is kept only when it points at the post on the site it came from.
 */
export interface PostMetadata {
  /** The post's text as plain text, or null when it has none. */
  caption: string | null;
  /** When the post was made, in milliseconds since 1970 (UTC). */
  postedAt: number | null;
  /** The post on its own site. */
  url: string | null;
}

/** The longest caption that is shown; the rest is cut. */
export const CAPTION_MAX = 4000;

/** The sidecar gallery-dl writes beside a file with `--write-metadata`. */
export const metadataPathOf = (path: string) => `${path}.json`;

/** A sidecar bigger than this is not read. */
export const METADATA_MAX_BYTES = 2 * 1024 * 1024;

type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);
const idText = (value: unknown): string | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? String(value) : typeof value === "string" ? value : null;

/** Hosts a post link may point at, by gallery-dl's `category`. */
const POST_HOSTS: Record<string, readonly string[]> = {
  twitter: ["x.com", "twitter.com"],
  instagram: ["instagram.com"],
  bluesky: ["bsky.app"],
  pixiv: ["pixiv.net"],
  reddit: ["reddit.com"],
  tiktok: ["tiktok.com"],
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** Plain text from a caption that may be HTML (Pixiv's is), with at most one blank line in a row. */
export function plainCaption(value: string): string | null {
  let result = value;
  if (/<[a-z/][^>]*>/i.test(result)) {
    result = result.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n\n").replace(/<[^>]*>/g, "");
  }
  return tidied(decodeEntities(result));
}

function tidied(value: string): string | null {
  const result = value
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (result === "") return null;
  return result.length > CAPTION_MAX ? `${result.slice(0, CAPTION_MAX).trimEnd()}…` : result;
}

/** gallery-dl writes dates as `YYYY-MM-DD HH:MM:SS` in UTC; some sites give ISO times or Unix seconds instead. */
export function metadataDate(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value < 1e11 ? value * 1000 : value;
  if (typeof value !== "string") return null;
  const plain = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(value.trim());
  const time = plain ? Date.UTC(+plain[1]!, +plain[2]! - 1, +plain[3]!, +plain[4]!, +plain[5]!, +plain[6]!) : Date.parse(value);
  return Number.isFinite(time) && time > 0 ? time : null;
}

/** An https link on one of the hosts, or null. */
function postLink(value: string | null, hosts: readonly string[]): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  return hosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`)) ? url.href : null;
}

const HANDLE = /^[A-Za-z0-9_.-]{1,100}$/;
const NUMERIC_ID = /^\d{1,30}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function captionOf(data: Fields, category: string): string | null {
  if (category === "reddit") {
    const parts = [text(data.title), text(data.selftext)].filter((part): part is string => part !== null);
    return parts.length > 0 ? plainCaption(parts.join("\n\n")) : null;
  }
  if (category === "pixiv") {
    const caption = text(data.caption);
    const title = text(data.title);
    return plainCaption(caption && title ? `${title}\n\n${caption}` : (caption ?? title ?? ""));
  }
  for (const key of ["content", "description", "caption", "desc", "text", "title"]) {
    const value = text(data[key]);
    if (value) return plainCaption(value);
  }
  return null;
}

function urlOf(data: Fields, category: string): string | null {
  const hosts = POST_HOSTS[category];
  if (!hosts) return null;
  const given = postLink(text(data.post_url), hosts);
  if (given) return given;
  const author = isRecord(data.author) ? data.author : isRecord(data.user) ? data.user : null;
  switch (category) {
    case "twitter": {
      const id = idText(data.tweet_id);
      const name = author ? text(author.name) : null;
      if (!id || !NUMERIC_ID.test(id)) return null;
      return name && /^[A-Za-z0-9_]{1,15}$/.test(name) ? `https://x.com/${name}/status/${id}` : `https://x.com/i/status/${id}`;
    }
    case "pixiv": {
      const id = idText(data.id);
      return id && NUMERIC_ID.test(id) ? `https://www.pixiv.net/artworks/${id}` : null;
    }
    case "reddit": {
      const permalink = text(data.permalink);
      return permalink && /^\/(r|u|user)\/[^\s]+$/.test(permalink) ? postLink(`https://www.reddit.com${permalink}`, hosts) : null;
    }
    case "bluesky": {
      const id = idText(data.post_id);
      const handle = author ? text(author.handle) : null;
      return id && ID.test(id) && handle && HANDLE.test(handle) ? `https://bsky.app/profile/${handle}/post/${id}` : null;
    }
    case "tiktok": {
      const id = idText(data.id);
      const handle = author ? (text(author.uniqueId) ?? text(author.name)) : null;
      return id && NUMERIC_ID.test(id) && handle && HANDLE.test(handle) ? `https://www.tiktok.com/@${handle}/video/${id}` : null;
    }
    default:
      return null;
  }
}

/** Reads a parsed sidecar. Null when it isn't one. */
export function postMetadataOf(data: unknown): PostMetadata | null {
  if (!isRecord(data)) return null;
  const category = (text(data.category) ?? "").toLowerCase();
  const postedAt = metadataDate(data.date) ?? metadataDate(data.createdAt) ?? metadataDate(data.create_date) ?? metadataDate(data.created_at);
  const result = { caption: captionOf(data, category), postedAt, url: urlOf(data, category) };
  return result.caption === null && result.postedAt === null && result.url === null ? null : result;
}

/**
 * Reads a sidecar's text. X post ids are bigger than a JavaScript number holds exactly, so the id is taken from the
 * text itself rather than from the parsed number.
 */
export function postMetadataFromJson(source: string): PostMetadata | null {
  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch {
    return null;
  }
  if (!isRecord(data)) return null;
  const tweetId = /"tweet_id"\s*:\s*"?(\d{1,30})"?/.exec(source)?.[1];
  return postMetadataOf(tweetId ? { ...data, tweet_id: tweetId } : data);
}

/**
 * Checks a value that came over the network, so a phone shows nothing it can't trust. The caption is plain text already:
 * read as HTML once more, a "<b>" someone wrote in it would be gone.
 */
export function readPostMetadata(value: unknown): PostMetadata | null {
  if (!isRecord(value)) return null;
  const caption = typeof value.caption === "string" ? tidied(value.caption) : null;
  const postedAt = typeof value.postedAt === "number" && Number.isFinite(value.postedAt) && value.postedAt > 0 ? value.postedAt : null;
  const url = typeof value.url === "string" ? postLink(value.url, Object.values(POST_HOSTS).flat()) : null;
  return caption === null && postedAt === null && url === null ? null : { caption, postedAt, url };
}

const SITE_NAMES: [string, string][] = [
  ["x.com", "X"],
  ["twitter.com", "X"],
  ["instagram.com", "Instagram"],
  ["bsky.app", "Bluesky"],
  ["pixiv.net", "Pixiv"],
  ["reddit.com", "Reddit"],
  ["tiktok.com", "TikTok"],
];

/** "Open on X" and the like, for a post link; "Open the post" when the site has no name here. */
export function postLinkLabel(url: string): string {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "Open the post";
  }
  const name = SITE_NAMES.find(([domain]) => host === domain || host.endsWith(`.${domain}`))?.[1];
  return name ? `Open on ${name}` : "Open the post";
}

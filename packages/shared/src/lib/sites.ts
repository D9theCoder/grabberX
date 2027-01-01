import { isHost, linkUrl, pathSegments } from "./links";
import type { Content, JobSpec, Media, SiteId, StoryKind } from "./spec";

export interface SiteDef {
  id: SiteId;
  label: string;
  /** Fixed text shown before the account input, e.g. "@". */
  prefix: string;
  placeholder: string;
  beta: boolean;
  /**
   * The site does not rate-limit its listing, so several gallery-dl processes may walk one profile at once
   * (each lists the whole profile and downloads its own slice). Off for sites whose API limits requests.
   */
  parallel: boolean;
  supportsSize: boolean;
  /** Hostnames accepted in a pasted profile URL (without www/mobile). */
  hosts: string[];
  /** The bare account must match this. */
  handlePattern: RegExp;
  /** Shown when the account does not match handlePattern. */
  handleError: string;
  /** Shown when a pasted link points somewhere else. */
  linkError: string;
  urlFor(account: string): string;
  /** The account (or last path segment) inside a pasted profile URL. */
  handleFromPath(segments: string[]): string | null;
  /** argv for one download step of a run: media selection flags only. */
  mediaOptions(media: Media): string[];
  /** What it has besides posts that gallery-dl can read. */
  stories: readonly StoryKind[];
  storyUrlFor?(kind: StoryKind, account: string): string;
}

/** First path segment of a pasted link that is never a profile. */
const NON_PROFILE_PATHS = new Set(
  "i home search hashtag notifications explore settings status intent share login signup p reel reels stories accounts".split(" "),
);

const IMAGE_EXTENSIONS = "'jpg','jpeg','png','webp','gif'";
export const VIDEO_EXTENSIONS = "'mp4','webm','mov','m4v'";
const EXTENSIONS: Record<Media, string> = {
  images: IMAGE_EXTENSIONS,
  videos: VIDEO_EXTENSIONS,
  all: `${IMAGE_EXTENSIONS},${VIDEO_EXTENSIONS}`,
};

const mediaFilter = (media: Media) => ["--filter", `extension in (${EXTENSIONS[media]})`];

/**
 * Videos stay on for photos too, and the filter leaves them out: a file's number counts every file of its post, and
 * the number is part of its name and its archive entry.
 */
const twitterMediaOptions = (media: Media) => ["-o", "extractor.twitter.videos=true", ...mediaFilter(media)];

const NO_STORIES = { stories: [] };

const firstProfile = ([first]: string[]) => (first && !NON_PROFILE_PATHS.has(first) ? first : null);

/** A story shared from the Instagram app is "instagram.com/s/<code>". */
const instagramProfile = (segments: string[]) => (segments[0] === "s" ? null : firstProfile(segments));

/** Only the profile's own page: a video, or the reposts and likes of someone, is not the account's posts. */
const tiktokProfile = ([first = "", second = "posts"]: string[]) => (/^@./.test(first) && second === "posts" ? first.slice(1) : null);

export const SITES: SiteDef[] = [
  {
    id: "x", label: "X", prefix: "@", placeholder: "username",
    beta: false, parallel: false, supportsSize: true,
    hosts: ["x.com", "twitter.com"],
    handlePattern: /^[A-Za-z0-9_]{1,15}$/,
    handleError: "X usernames are 1–15 letters, numbers or _",
    linkError: "That link isn't an X profile.",
    urlFor: (account) => `https://x.com/${account}/media`,
    handleFromPath: firstProfile,
    mediaOptions: twitterMediaOptions,
    ...NO_STORIES,
  },
  {
    id: "instagram", label: "Instagram", prefix: "@", placeholder: "username",
    beta: true, parallel: false, supportsSize: false,
    hosts: ["instagram.com"],
    handlePattern: /^(?!\.+$)[A-Za-z0-9._]{1,30}$/,
    handleError: "Instagram usernames are 1–30 letters, numbers, periods or _",
    linkError: "That link isn't an Instagram profile.",
    urlFor: (account) => `https://www.instagram.com/${account}/`,
    handleFromPath: instagramProfile,
    mediaOptions: mediaFilter,
    stories: ["stories", "highlights"],
    storyUrlFor: (kind, account) => `https://www.instagram.com/${kind === "stories" ? `stories/${account}` : `${account}/highlights`}/`,
  },
  {
    id: "tiktok", label: "TikTok", prefix: "@", placeholder: "username",
    beta: false, parallel: true, supportsSize: false,
    hosts: ["tiktok.com"],
    handlePattern: /^(?!\.+$)[A-Za-z0-9._]{1,24}$/,
    handleError: "TikTok usernames are 1–24 letters, numbers, periods or _",
    linkError: "That link isn't a TikTok profile.",
    urlFor: (account) => `https://www.tiktok.com/@${account}`,
    handleFromPath: tiktokProfile,
    mediaOptions: mediaFilter,
    stories: ["stories"],
    storyUrlFor: (_kind, account) => `https://www.tiktok.com/@${account}/stories`,
  },
  {
    id: "bluesky", label: "Bluesky", prefix: "bsky.app/profile/", placeholder: "name.bsky.social",
    beta: true, parallel: true, supportsSize: false,
    hosts: ["bsky.app"],
    handlePattern: /^(?!\.+$)[A-Za-z0-9._:-]{1,100}$/,
    handleError: "Bluesky handles look like name.bsky.social",
    linkError: "That link isn't a Bluesky profile.",
    urlFor: (account) => `https://bsky.app/profile/${account}`,
    handleFromPath: (segments) => (segments[0] === "profile" ? (segments[1] ?? null) : null),
    mediaOptions: mediaFilter,
    ...NO_STORIES,
  },
  {
    id: "pixiv", label: "Pixiv", prefix: "pixiv.net/users/", placeholder: "12345",
    beta: true, parallel: false, supportsSize: false,
    hosts: ["pixiv.net"],
    handlePattern: /^\d{1,12}$/,
    handleError: "Pixiv accounts are numeric user ids",
    linkError: "That link isn't a Pixiv profile.",
    urlFor: (account) => `https://www.pixiv.net/en/users/${account}`,
    handleFromPath: (segments) => (segments.includes("users") ? (segments[segments.indexOf("users") + 1] ?? null) : null),
    mediaOptions: mediaFilter,
    ...NO_STORIES,
  },
  {
    id: "reddit", label: "Reddit", prefix: "u/", placeholder: "username",
    beta: true, parallel: false, supportsSize: false,
    hosts: ["reddit.com"],
    handlePattern: /^[A-Za-z0-9_-]{1,20}$/,
    handleError: "Reddit usernames are 1–20 letters, numbers, - or _",
    linkError: "That link isn't a Reddit profile.",
    urlFor: (account) => `https://www.reddit.com/user/${account}/submitted/`,
    handleFromPath: ([first, second]) =>
      first === "u" || first === "user" ? (second ?? null) : first === "r" ? null : (first ?? null),
    mediaOptions: mediaFilter,
    ...NO_STORIES,
  },
  {
    id: "url", label: "Other URL", prefix: "", placeholder: "https://",
    beta: true, parallel: true, supportsSize: false,
    hosts: [],
    handlePattern: /^https?:\/\/\S+$/i,
    handleError: "Enter the full URL, starting with http:// or https://",
    linkError: "Enter the full URL, starting with http:// or https://",
    urlFor: (account) => account,
    handleFromPath: () => null,
    mediaOptions: mediaFilter,
    ...NO_STORIES,
  },
];

export function siteDef(site: SiteId): SiteDef {
  const def = SITES.find((entry) => entry.id === site);
  if (!def) throw new Error(`unknown site: ${site}`);
  return def;
}

export const FOLDER_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

/** Accepts a handle or a pasted profile URL. Returns the normalized account, or a user-facing message. */
export function validateAccount(
  site: SiteId,
  input: string,
): { ok: true; account: string } | { ok: false; message: string } {
  const def = siteDef(site);
  const raw = input.trim();
  const fail = (message: string) => ({ ok: false as const, message });

  if (def.id === "url") {
    return def.handlePattern.test(raw)
      ? { ok: true, account: raw }
      : fail(raw ? def.handleError : "Paste the page URL.");
  }
  if (!raw) return fail("Enter an account.");

  let handle = raw;
  const link = linkUrl(raw);
  if (link) {
    const host = link.hostname.toLowerCase().replace(/^(www|mobile|m)\./, "");
    const candidate = def.hosts.includes(host) ? def.handleFromPath(pathSegments(link)) : null;
    if (!candidate) return fail(def.linkError);
    handle = candidate;
  }
  handle = handle.replace(/^@/, "");
  const isPage = (def.id === "x" || def.id === "instagram") && NON_PROFILE_PATHS.has(handle);
  return def.handlePattern.test(handle) && !isPage ? { ok: true, account: handle } : fail(def.handleError);
}

/** The named site a page URL points to, so a generic "Other URL" run still follows that site's rules. */
export function siteForUrl(url: string): SiteDef | null {
  const host = linkUrl(url.trim())?.hostname.toLowerCase();
  return (host && SITES.find((def) => isHost(host, ...def.hosts))) || null;
}

export interface FollowedLink {
  site: SiteId;
  account: string;
  /** Set when the link is of the account's stories, not of its posts. */
  content?: Content[];
}

/** The account whose stories or highlights a link shows. One story by itself is not that. */
export function storiesLink(url: URL): FollowedLink | null {
  const [first = "", second = "", third] = pathSegments(url);
  const at = (site: SiteId, handle: string, kind: StoryKind) => {
    const parsed = validateAccount(site, handle);
    return parsed.ok ? { site, account: parsed.account, content: [kind] } : null;
  };
  if (third !== undefined) return null;
  switch (siteForUrl(url.toString())?.id) {
    case "instagram":
      if (first === "stories") return second && second !== "highlights" ? at("instagram", second, "stories") : null;
      return second === "highlights" ? at("instagram", first, "highlights") : null;
    case "tiktok":
      return first.startsWith("@") && second === "stories" ? at("tiktok", first, "stories") : null;
    default:
      return null;
  }
}

/** What a pasted link means on a named site's form: the site it belongs to and the account, or the link itself. */
export function followLink(site: SiteId, raw: string): FollowedLink | null {
  const text = raw.trim();
  const link = linkUrl(text);
  if (!link || site === "url") return null;
  const stories = storiesLink(link);
  if (stories) return stories;
  const named = siteForUrl(text);
  if (named) {
    const parsed = validateAccount(named.id, text);
    if (parsed.ok) return { site: named.id, account: parsed.account };
    // A TikTok video, or the reposts of an account, is downloaded by its address.
    if (named.id !== "tiktok") return null;
  }
  return /^https?:\/\//i.test(text) && pathSegments(link).length > 0 ? { site: "url", account: text } : null;
}

/** The <acct> folder name for a spec: spec.folder when set, else derived from the account. */
export function folderNameFor(spec: Pick<JobSpec, "site" | "account" | "folder">): string {
  const explicit = spec.folder?.trim();
  if (explicit) return safeFolder(explicit);
  if (spec.site === "url") return safeFolder(folderFromUrl(spec.account));
  return safeFolder(spec.account.replace(/^@/, ""));
}

function folderFromUrl(account: string): string {
  try {
    const url = new URL(account);
    const host = url.hostname.replace(/^www\./, "");
    const last = pathSegments(url).at(-1);
    return last ? `${host}_${last}` : host;
  } catch {
    return account;
  }
}

function safeFolder(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 64);
  return cleaned.replace(/\.+$/, "") || "account";
}

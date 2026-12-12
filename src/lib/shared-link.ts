/** What a link shared from another app points at: one post, a profile, or both. */
import { folderNameFor, validateAccount } from "@/lib/sites";
import type { JobSpec, SiteId } from "@/lib/spec";

export type SharedSiteName = "x" | "instagram" | "tiktok" | "pixiv" | "reddit" | "bluesky";

export interface SharedLink {
  /** The link, without tracking parameters for the sites grabberX knows. */
  url: string;
  /** Null for any other page. */
  name: SharedSiteName | null;
  /** The profile behind the link, as the Download form takes it. */
  account: { site: SiteId; input: string } | null;
  /** Set when the link is one post. `id` is set where the run can name the post by it (an X post with a handle). */
  post: { url: string; id: string | null } | null;
}

const URL_IN_TEXT = /https?:\/\/[^\s<>"']+/gi;
const TRAILING_PUNCTUATION = /[).,;:!?\]}»”’]+$/;

type Found = Pick<SharedLink, "account" | "post">;

const NOTHING: Found = { account: null, post: null };

function parse(raw: string): URL | null {
  const text = raw.trim();
  const candidate = /^https?:\/\//i.test(text) ? text : /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+\//.test(text) ? `https://${text}` : null;
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    return url.username === "" && url.password === "" ? url : null;
  } catch {
    return null;
  }
}

function siteNameOf(host: string): SharedSiteName | null {
  const is = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (is("x.com") || is("twitter.com")) return "x";
  if (is("instagram.com")) return "instagram";
  if (is("tiktok.com")) return "tiktok";
  if (is("pixiv.net")) return "pixiv";
  if (is("reddit.com") || is("redd.it")) return "reddit";
  if (is("bsky.app")) return "bluesky";
  return null;
}

function accountOf(site: SiteId, input: string): Found["account"] {
  const result = validateAccount(site, input);
  return result.ok ? { site, input: result.account } : null;
}

const DIGITS = /^\d{1,30}$/;

function readX(url: URL, [first = "", second = "", third = "", fourth = ""]: string[]): Found {
  if (first === "i") {
    const id = second === "status" ? third : second === "web" && third === "status" ? fourth : "";
    return DIGITS.test(id) ? { account: null, post: { url: `https://x.com/i/status/${id}`, id: null } } : NOTHING;
  }
  const account = accountOf("x", url.toString());
  if (second !== "status" || !DIGITS.test(third) || !account) return { account, post: null };
  return { account, post: { url: `https://x.com/${account.input}/status/${third}`, id: third } };
}

function readInstagram(url: URL, [first = "", second = "", third = ""]: string[]): Found {
  const post = { url: url.toString(), id: null };
  if (["p", "reel", "reels", "tv", "share"].includes(first)) return second ? { account: null, post } : NOTHING;
  if (first === "stories") {
    if (second === "highlights") return third ? { account: null, post } : NOTHING;
    const account = second ? accountOf("instagram", second) : null;
    return { account, post: third ? post : null };
  }
  const account = first ? accountOf("instagram", url.toString()) : null;
  return { account, post: ["p", "reel", "tv"].includes(second) && third ? post : null };
}

function readTikTok(url: URL, [first = "", second = "", third = ""]: string[]): Found {
  const post = { url: url.toString(), id: null };
  // vm.tiktok.com and vt.tiktok.com are the app's short links to one video.
  if (/^v[mt]\./i.test(url.hostname) || first === "t") return { account: null, post };
  if (!first.startsWith("@")) return NOTHING;
  const account = accountOf("url", `https://www.tiktok.com/${first}`);
  return { account, post: (second === "video" || second === "photo") && third ? post : null };
}

function readPixiv(url: URL, segments: string[]): Found {
  const after = (word: string) => {
    const at = segments.indexOf(word);
    const id = at < 0 ? "" : (segments[at + 1] ?? "");
    return DIGITS.test(id) ? id : null;
  };
  if (after("artworks")) return { account: null, post: { url: url.toString(), id: null } };
  const user = after("users");
  return { account: user ? accountOf("pixiv", user) : null, post: null };
}

function readReddit(url: URL, [first = "", second = "", third = ""]: string[]): Found {
  const post = { url: url.toString(), id: null };
  if (url.hostname.endsWith("redd.it")) return first ? { account: null, post } : NOTHING;
  if (first === "user" || first === "u") {
    const account = second ? accountOf("reddit", second) : null;
    return { account, post: third === "comments" || third === "s" ? post : null };
  }
  const isPost = first === "gallery" || first === "comments" || (first === "r" && (third === "comments" || third === "s"));
  return isPost ? { account: null, post } : NOTHING;
}

function readBluesky(url: URL, [first = "", second = "", third = "", fourth = ""]: string[]): Found {
  if (first !== "profile" || !second) return NOTHING;
  return {
    account: accountOf("bluesky", second),
    post: third === "post" && fourth ? { url: url.toString(), id: null } : null,
  };
}

const READERS: Record<SharedSiteName, (url: URL, segments: string[]) => Found> = {
  x: readX,
  instagram: readInstagram,
  tiktok: readTikTok,
  pixiv: readPixiv,
  reddit: readReddit,
  bluesky: readBluesky,
};

/** One link, with or without its `https://`. Null when the text is not a link. */
export function readSharedLink(raw: string): SharedLink | null {
  const url = parse(raw);
  if (!url) return null;
  const name = siteNameOf(url.hostname.toLowerCase());
  if (!name) return { url: url.toString(), name: null, ...NOTHING };
  url.protocol = "https:";
  url.search = "";
  url.hash = "";
  const segments = url.pathname.split("/").filter(Boolean);
  return { url: url.toString(), name, ...READERS[name](url, segments) };
}

/** The link in what an app shared: apps put their own words around it. A post wins, then a profile, then any link. */
export function findSharedLink(text: string): SharedLink | null {
  const links = [...text.matchAll(URL_IN_TEXT)]
    .map((match) => readSharedLink(match[0].replace(TRAILING_PUNCTUATION, "")))
    .filter((link) => link !== null);
  return links.find((link) => link.post) ?? links.find((link) => link.account) ?? links[0] ?? null;
}

/** The folder one post is saved in: its account's when the link names one, else the site's own folder for posts. */
export function postFolderOf(link: SharedLink): string {
  if (link.account) return folderNameFor({ site: link.account.site, account: link.account.input });
  return link.name ? `${link.name}_posts` : folderNameFor({ site: "url", account: link.url });
}

/** A run of one post's address as "Other URL". It says nothing about an account, so no update is built from it. */
export function isPostLinkRun(spec: Pick<JobSpec, "site" | "account">): boolean {
  return spec.site === "url" && readSharedLink(spec.account)?.post != null;
}

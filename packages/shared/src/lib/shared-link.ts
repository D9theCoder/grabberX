/** What a link shared from another app points at: one post, a profile, or both. */
import { isHost, linkUrl, pathSegments, POST_ID } from "./links";
import { folderNameFor, storiesLink, validateAccount } from "./sites";
import type { Content, JobSpec, SiteId, StoryKind } from "./spec";

type SharedSiteName = "x" | "instagram" | "tiktok" | "pixiv" | "reddit" | "bluesky";

export interface SharedLink {
  /** The link, without tracking parameters for the sites grabberX knows. */
  url: string;
  /** Null for any other page. */
  name: SharedSiteName | null;
  /** The profile behind the link, as the Download form takes it. */
  account: { site: SiteId; input: string; content?: Content[] } | null;
  /** Set when the link is one post. `id` is set where the run can name the post by it (an X post with a handle). */
  post: { url: string; id: string | null } | null;
}

type Found = Pick<SharedLink, "account" | "post">;

const NOTHING: Found = { account: null, post: null };
const postAt = (url: URL | string, id: string | null = null): Found["post"] => ({ url: url.toString(), id });
const onlyPost = (url: URL | string): Found => ({ account: null, post: postAt(url) });

function accountOf(site: SiteId, input: string): Found["account"] {
  const result = validateAccount(site, input);
  return result.ok ? { site, input: result.account } : null;
}

function readX(url: URL, [first = "", second = "", third = "", fourth = ""]: string[]): Found {
  if (first === "i") {
    const id = second === "status" ? third : second === "web" && third === "status" ? fourth : "";
    return POST_ID.test(id) ? onlyPost(`https://x.com/i/status/${id}`) : NOTHING;
  }
  const account = accountOf("x", url.toString());
  if (second !== "status" || !POST_ID.test(third) || !account) return { account, post: null };
  return { account, post: postAt(`https://x.com/${account.input}/status/${third}`, third) };
}

function readInstagram(url: URL, [first = "", second = "", third = ""]: string[]): Found {
  if (["p", "reel", "reels", "tv", "share"].includes(first)) return second ? onlyPost(url) : NOTHING;
  if (first === "stories") {
    if (second === "highlights") return third ? onlyPost(url) : NOTHING;
    return { account: second ? accountOf("instagram", second) : null, post: third ? postAt(url) : null };
  }
  if (first === "s") return second ? onlyPost(url) : NOTHING;
  const account = first ? accountOf("instagram", url.toString()) : null;
  return { account, post: ["p", "reel", "tv"].includes(second) && third ? postAt(url) : null };
}

function readTikTok(url: URL, [first = "", second = "", third = ""]: string[]): Found {
  // vm.tiktok.com and vt.tiktok.com are the app's short links to one video.
  if (/^v[mt]\./i.test(url.hostname) || first === "t") return onlyPost(url);
  if (!first.startsWith("@")) return NOTHING;
  const account = accountOf("tiktok", first);
  return { account, post: (second === "video" || second === "photo") && third ? postAt(url) : null };
}

function readPixiv(url: URL, segments: string[]): Found {
  const after = (word: string) => {
    const at = segments.indexOf(word);
    const id = at < 0 ? "" : (segments[at + 1] ?? "");
    return POST_ID.test(id) ? id : null;
  };
  if (after("artworks")) return onlyPost(url);
  const user = after("users");
  return { account: user ? accountOf("pixiv", user) : null, post: null };
}

function readReddit(url: URL, [first = "", second = "", third = ""]: string[]): Found {
  if (url.hostname.endsWith("redd.it")) return first ? onlyPost(url) : NOTHING;
  if (first === "user" || first === "u") {
    const account = second ? accountOf("reddit", second) : null;
    return { account, post: third === "comments" || third === "s" ? postAt(url) : null };
  }
  const isPost = first === "gallery" || first === "comments" || (first === "r" && (third === "comments" || third === "s"));
  return isPost ? onlyPost(url) : NOTHING;
}

function readBluesky(url: URL, [first = "", second = "", third = "", fourth = ""]: string[]): Found {
  if (first !== "profile" || !second) return NOTHING;
  return { account: accountOf("bluesky", second), post: third === "post" && fourth ? postAt(url) : null };
}

const KNOWN: ReadonlyArray<[SharedSiteName, string[], (url: URL, segments: string[]) => Found]> = [
  ["x", ["x.com", "twitter.com"], readX],
  ["instagram", ["instagram.com"], readInstagram],
  ["tiktok", ["tiktok.com"], readTikTok],
  ["pixiv", ["pixiv.net"], readPixiv],
  ["reddit", ["reddit.com", "redd.it"], readReddit],
  ["bluesky", ["bsky.app"], readBluesky],
];

/** One link, with or without its `https://`. Null when the text is not a link. */
export function readSharedLink(raw: string): SharedLink | null {
  const url = linkUrl(raw.trim());
  if (!url || url.username !== "" || url.password !== "") return null;
  const known = KNOWN.find(([, hosts]) => isHost(url.hostname.toLowerCase(), ...hosts));
  if (!known) return { url: url.toString(), name: null, ...NOTHING };
  const [name, , read] = known;
  // A story shared from a highlight names itself only after the "?".
  const story = name === "instagram" && pathSegments(url)[0] === "s" ? url.searchParams.get("story_media_id") : null;
  url.protocol = "https:";
  url.search = story && POST_ID.test(story) ? `?story_media_id=${story}` : "";
  url.hash = "";
  const found = read(url, pathSegments(url));
  const stories = storiesLink(url);
  if (stories && found.account) found.account.content = stories.content;
  return { url: url.toString(), name, ...found };
}

/** The link in what an app shared: apps put their own words around it. A post wins, then a profile, then any link. */
export function findSharedLink(text: string): SharedLink | null {
  const links = [...text.matchAll(/https?:\/\/[^\s<>"']+/gi)]
    // Punctuation that closes the sentence around a link is not part of it.
    .map((match) => readSharedLink(match[0].replace(/[).,;:!?\]}»”’]+$/, "")))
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

/** The kind of story a link is of, when it is one story or one highlight. */
export function storyOfLink(spec: Pick<JobSpec, "site" | "account">): StoryKind | null {
  if (spec.site !== "url") return null;
  const link = readSharedLink(spec.account);
  if (link?.name !== "instagram" || !link.post) return null;
  const [first, second] = pathSegments(new URL(link.post.url));
  if (first === "s") return "highlights";
  return first !== "stories" ? null : second === "highlights" ? "highlights" : "stories";
}

/** A run of one post, by its address or by its id. What it was asked for says nothing about how its account is updated. */
export const isOnePostRun = (spec: Pick<JobSpec, "site" | "account" | "postId">): boolean => spec.postId !== undefined || isPostLinkRun(spec);

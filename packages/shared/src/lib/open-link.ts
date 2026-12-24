/**
 * Links that don't say what they are of (ADR-47). An app's Share button gives an address that only leads to the real one
 * ("vt.tiktok.com/ZS…", "instagram.com/share/…"), and a post's own link often names no account. The site is asked for
 * both, so that a profile is downloaded as that account and a post lands in its account's album.
 */
import { isHost, linkUrl, pathSegments } from "./links";
import { postFolderOf, readSharedLink } from "./shared-link";
import type { SharedLink } from "./shared-link";
import { folderNameFor, siteForUrl, validateAccount } from "./sites";
import type { JobSpec, SiteId } from "./spec";

export interface WebAnswer {
  status: number;
  /** Where it leads, as the answer's `Location` has it. */
  location: string | null;
  /** The page, when it was asked for. */
  text: string;
}

/** What gallery-dl says of a link when it is asked for its first file only. */
export interface Asked {
  /** Where it leads, for a link that only leads on. */
  leads?: string;
  /** The account's name, or its number on Pixiv. */
  owner?: string;
}

/** How the PC's server and the phone reach a site. Each throws, or answers null, when it can't. */
export interface LinkTools {
  web(url: string, method: "HEAD" | "GET", headers: Record<string, string>): Promise<WebAnswer>;
  /** gallery-dl itself, with the sign-in it has. Slower, so it comes last. */
  galleryDl(url: string): Promise<Asked | null>;
}

/** `gone`: the site says there is nothing behind it. `unreachable`: it didn't say where the link goes. */
export type OpenedLink = { ok: true; link: SharedLink } | { ok: false; reason: "gone" | "unreachable" };

interface ShareKind {
  /** For the messages, and for sites grabberX has no name for. */
  label: string;
  /** Null for a site that is only "Other URL". */
  site: SiteId | null;
  hosts: string[];
  is(url: URL, segments: string[]): boolean;
  headers?: Record<string, string>;
}

const CODE = /^[A-Za-z0-9_-]{5,}$/;

const KINDS: ShareKind[] = [
  {
    label: "TikTok",
    site: "tiktok",
    hosts: ["tiktok.com"],
    is: (url, [first = "", second = ""]) => (/^v[mt]\./.test(url.hostname) ? CODE.test(first) : first === "t" && CODE.test(second)),
    // As TikTok answers link previews. Anything else gets a page with a script instead of the address.
    headers: { "user-agent": "facebookexternalhit/1.1" },
  },
  {
    label: "Instagram",
    site: "instagram",
    hosts: ["instagram.com"],
    is: (_url, [first, second]) => first === "share" && Boolean(second),
    headers: { "sec-fetch-dest": "empty", "sec-fetch-mode": "navigate", "sec-fetch-site": "same-origin" },
  },
  {
    label: "Reddit",
    site: "reddit",
    hosts: ["reddit.com"],
    is: (_url, [first = "", second, third, fourth]) => ["r", "u", "user"].includes(first) && Boolean(second) && third === "s" && Boolean(fourth),
  },
  { label: "Pixiv", site: "pixiv", hosts: ["pixiv.net", "pixiv.me"], is: (url, segments) => url.hostname === "pixiv.me" && segments.length === 1 },
  { label: "Facebook", site: null, hosts: ["facebook.com", "fb.watch"], is: (url, [first, second]) => (url.hostname === "fb.watch" ? Boolean(first) : first === "share" && Boolean(second)) },
];

const kindOf = (url: URL): ShareKind | undefined => KINDS.find((kind) => isHost(url.hostname, ...kind.hosts) && kind.is(url, pathSegments(url)));

/** A share link by itself, without what tracks who shared it. Null for anything else. */
function readShare(raw: string): { url: string; kind: ShareKind } | null {
  const url = linkUrl(raw.trim());
  if (!url || url.username !== "" || url.password !== "" || url.port !== "") return null;
  const kind = kindOf(url);
  if (!kind) return null;
  url.protocol = "https:";
  url.search = "";
  url.hash = "";
  return { url: url.toString(), kind };
}

/** The share link in what was typed, pasted or shared, with any words around it. */
export function shareLinkIn(text: string): string | null {
  for (const [word] of text.matchAll(/(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>"']+/gi)) {
    const found = readShare(word.replace(/[).,;:!?\]}»”’]+$/, ""));
    if (found) return found.url;
  }
  return null;
}

/** The site a share link is of, as the form shows it until the link is open. */
export const siteOfShare = (link: string): SiteId => readShare(link)?.kind.site ?? "url";

const nameOf = (link: string): string => readShare(link)?.kind.label ?? "The site";
export const openingText = (link: string): string => `Asking ${nameOf(link)} where this link goes…`;
export const OWNER_TEXT = "Looking up whose post this is…";
export const linkProblem = (link: string, reason: "gone" | "unreachable"): string =>
  reason === "gone"
    ? `${nameOf(link)} has nothing behind this link. It may have been deleted.`
    : `${nameOf(link)} didn't say where this link goes. Check the connection and press Download to try again.`;

const MOST_HOPS = 5;

/** Follows a share link, and never to another site, whatever an answer says. */
async function follow(share: { url: string; kind: ShareKind }, tools: LinkTools): Promise<OpenedLink> {
  const { kind } = share;
  let at = share.url;
  let gone = false;
  /** A post whose address hides its account. Asked once more, the site may name it. */
  let nameless: SharedLink | null = null;
  for (let hop = 0; hop < MOST_HOPS; hop += 1) {
    const answer = await tools.web(at, "HEAD", kind.headers ?? {}).catch(() => null);
    if (!answer) break;
    gone = answer.status === 404 || answer.status === 410;
    if (!answer.location) break;
    const url = inside(answer.location, at, kind);
    if (!url) break;
    const real = realLink(url, kind);
    if (real && (real.account || kind.site === null)) return { ok: true, link: real };
    nameless = real ?? nameless;
    // TikTok sends a link whose post is gone to its front page.
    gone = pathSegments(url).length === 0;
    if (gone) break;
    at = url.toString();
  }
  if (nameless) return { ok: true, link: nameless };
  if (gone) return { ok: false, reason: "gone" };
  const leads = (await tools.galleryDl(share.url).catch(() => null))?.leads;
  const url = leads ? inside(leads, share.url, kind) : null;
  const real = url && realLink(url, kind);
  return real ? { ok: true, link: real } : { ok: false, reason: "unreachable" };
}

/** React Native's `URL` takes no base, so a path is put after the site by hand. */
function absolute(location: string, from: string): URL | null {
  try {
    return new URL(/^\/(?!\/)/.test(location) ? `https://${new URL(from).hostname}${location}` : location);
  } catch {
    return null;
  }
}

/** An address the link led to, when it is still the same site's. */
function inside(location: string, from: string, kind: ShareKind): URL | null {
  let url = absolute(location, from);
  // Someone who isn't signed in is sent to a page that has the address in it.
  const next = url && /^\/(?:accounts\/)?login/.test(url.pathname) ? url.searchParams.get("next") : null;
  if (next) url = absolute(next, from);
  if (!url) return null;
  if (url.protocol === "http:") url.protocol = "https:";
  return url.protocol === "https:" && url.port === "" && isHost(url.hostname, ...kind.hosts) ? url : null;
}

/** The account or post an address is of. Null for a page that is neither, and for another share link. */
function realLink(url: URL, kind: ShareKind): SharedLink | null {
  const [first = "", second = "", third = ""] = pathSegments(url);
  if (kind.site === "tiktok") {
    // An older kind of address, and one that hides the account.
    const id = /^\d+/.exec(first === "v" ? second : (first === "share" || first === "@") && (second === "video" || second === "photo") ? third : "")?.[0];
    if (id) return readSharedLink(`https://www.tiktok.com/@/video/${id}`);
  }
  if (kindOf(url)) return null;
  const link = readSharedLink(url.toString());
  if (kind.site === null) return first === "" || first === "login" ? null : link;
  return link && (link.post || link.account) ? link : null;
}

/** Whose post it is, asked of the public pages the sites have for showing a post elsewhere. */
async function publicOwner(link: SharedLink, tools: LinkTools): Promise<string | undefined> {
  const url = link.post!.url;
  const card = async (address: string): Promise<Record<string, unknown>> => JSON.parse((await tools.web(`${address}?url=${encodeURIComponent(url)}`, "GET", {})).text) as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const lastPart = (value: unknown) => text(value).replace(/\/+$/, "").split("/").at(-1);
  switch (link.name) {
    case "x":
      return lastPart((await card("https://publish.x.com/oembed")).author_url);
    case "tiktok":
      return lastPart((await card("https://www.tiktok.com/oembed")).author_url)?.replace(/^@/, "");
    case "reddit":
      return text((await card("https://www.reddit.com/oembed")).author_name);
    case "instagram": {
      const page = (await tools.web(url, "GET", {})).text;
      const own = /<meta[^>]+property="og:url"[^>]+content="https:\/\/www\.instagram\.com\/([\w.]+)\/(?:p|reel|tv)\//.exec(page)?.[1];
      return own ?? /<meta[^>]+(?:name="twitter:title"|property="og:title")[^>]+content="[^"]*\((?:@|&#064;)([\w.]+)\)/.exec(page)?.[1];
    }
    default:
      return undefined;
  }
}

/** The post's link with its account in it, where the site has such an address, so that the link alone says it later. */
function named(link: SharedLink, site: SiteId, owner: string): SharedLink {
  const valid = validateAccount(site, owner);
  if (!valid.ok) return link;
  const input = valid.account;
  const segments = pathSegments(new URL(link.post!.url));
  const last = segments.at(-1)!;
  let url = link.post!.url;
  if (link.name === "x") url = `https://x.com/${input}/status/${last}`;
  if (link.name === "tiktok") url = `https://www.tiktok.com/@${input}/video/${last}`;
  if (link.name === "instagram" && ["p", "reel", "tv"].includes(segments[0]!) && segments[1]) url = `https://www.instagram.com/${input}/${segments[0]}/${segments[1]}/`;
  const read = readSharedLink(url);
  return read?.post && read.account ? read : { ...link, account: { site, input } };
}

/** Finds whose post a link is of. The link as it was when nobody says. */
async function withOwner(link: SharedLink, tools: LinkTools): Promise<SharedLink> {
  const site = siteForUrl(link.url)?.id;
  if (!link.post || link.account || !link.name || !site || site === "url") return link;
  const valid = (name: string | undefined) => (name && validateAccount(site, name).ok ? name : undefined);
  const owner = valid(await publicOwner(link, tools).catch(() => undefined)) ?? valid((await tools.galleryDl(link.post.url).catch(() => null))?.owner);
  return owner ? named(link, site, owner) : link;
}

/** The link in a field or a download that a site has to be asked about first. `share` ones can't be used before that. */
export function unopened(text: string): { url: string; share: boolean } | null {
  const share = shareLinkIn(text);
  if (share) return { url: share, share: true };
  const link = readSharedLink(text);
  return link?.name && link.post && !link.account ? { url: link.post.url, share: false } : null;
}

/** Opens a link `unopened` found. One that names its account already is answered as it is. */
export async function openLink(url: string, tools: LinkTools): Promise<OpenedLink> {
  const share = readShare(url);
  if (!share) {
    const link = readSharedLink(url);
    return link ? { ok: true, link: await withOwner(link, tools) } : { ok: false, reason: "gone" };
  }
  const opened = await follow(share, tools);
  return opened.ok ? { ok: true, link: await withOwner(opened.link, tools) } : opened;
}

type Target = Pick<JobSpec, "site" | "account"> & Partial<Pick<JobSpec, "folder" | "postId" | "content">>;

/** What a download asked for by such a link is of, now that it is open. A folder that only the old link gave is left behind. */
export function openedSpec<T extends Target>(spec: T, link: SharedLink): T {
  const { folder, content, ...rest } = spec;
  const before = readSharedLink(unopened(spec.account)?.url ?? spec.account);
  const named = folder?.trim();
  const given = [before && postFolderOf(before), folderNameFor({ site: "url", account: spec.account }), postFolderOf(link)];
  const chosen = named && !given.includes(named) ? { folder: named } : {};
  if (link.post) return { ...rest, site: "url", account: link.post.url, folder: postFolderOf(link), ...chosen } as unknown as T;
  if (!link.account) return { ...rest, site: "url", account: link.url, ...chosen } as unknown as T;
  const asked = link.account.content ?? content;
  return { ...rest, site: link.account.site, account: link.account.input, ...chosen, ...(asked ? { content: asked } : {}) } as unknown as T;
}

export type OpenedSpec<T> = { ok: true; spec: T; whose?: { site: SiteId; account: string } } | { ok: false; error: string };

/**
 * A download with its link opened. One without such a link comes back as it is. `whose`: the account whose folder a post
 * goes to, unless the person named another.
 */
export async function withOpenedLink<T extends Target>(spec: T, open: (url: string) => Promise<OpenedLink>): Promise<OpenedSpec<T>> {
  const asked = /[/.]/.test(spec.account) ? unopened(spec.account) : null;
  if (!asked) return { ok: true, spec };
  const opened = await open(asked.url);
  if (!opened.ok) return asked.share ? { ok: false, error: linkProblem(asked.url, opened.reason) } : { ok: true, spec };
  const { link } = opened;
  const next = openedSpec(spec, link);
  const own = link.post && link.account && next.folder === postFolderOf(link);
  return { ok: true, spec: next, ...(own ? { whose: { site: link.account!.site, account: link.account!.input } } : {}) };
}

/** What is asked of gallery-dl: the first file's details, and nothing saved. */
export const askArgv = (url: string, cookies: readonly string[] = []): string[] => ["-j", "--range", "1", "--no-colors", ...cookies, url];

/** Reads what `askArgv` printed: `[2, details]`, `[3, address, details]` and, for a link that leads on, `[6, address, details]`. */
export function readAsked(output: string): Asked | null {
  let messages: unknown;
  try {
    messages = JSON.parse(output.slice(output.indexOf("[")));
  } catch {
    return null;
  }
  if (!Array.isArray(messages)) return null;
  for (const message of messages as unknown[]) {
    if (!Array.isArray(message)) continue;
    if (message[0] === 6 && typeof message[1] === "string") return { leads: message[1] };
    const details = message.at(-1) as Record<string, unknown> | null;
    if ((message[0] !== 2 && message[0] !== 3) || typeof details !== "object" || details === null) continue;
    const owner = ownerIn(details);
    if (owner) return { owner };
  }
  return null;
}

function ownerIn(details: Record<string, unknown>): string | undefined {
  const { user, author, username } = details;
  const part = (value: unknown, key: string) => (typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined);
  const all = details.category === "pixiv" ? [part(user, "id")] : [username, author, user, part(author, "name"), part(author, "uniqueId"), part(user, "username")];
  const found = all.find((value) => (typeof value === "string" && value !== "") || typeof value === "number");
  return found === undefined ? undefined : String(found);
}


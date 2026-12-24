/** What an account field holds, on the PC and the phone alike: a name, an account's link, or the link of one post. */
import { linkUrl } from "./links";
import { shareLinkIn, siteOfShare, unopened } from "./open-link";
import { findSharedLink, postFolderOf, readSharedLink } from "./shared-link";
import type { SharedLink } from "./shared-link";
import { followLink, siteDef, validateAccount } from "./sites";
import type { Content, JobSpec, SiteId } from "./spec";

export interface Field {
  site: SiteId;
  /** What the field shows. */
  input: string;
  /** Set when a link of one post was pasted, dropped or shared: the field then shows the account behind it, if it names one. */
  link: SharedLink | null;
}

export interface TakenField extends Field {
  /** What a link asks for by itself, such as an account's stories. */
  content?: Content[];
}

const shareField = (url: string): TakenField => ({ site: siteOfShare(url), input: url, link: null });

/** The field for a link: the account it names, else the link itself as "Other URL". A share link waits to be opened. */
export function fieldOfLink(link: SharedLink): TakenField {
  const share = shareLinkIn(link.url);
  if (share) return shareField(share);
  const { account, post } = link;
  return {
    site: account?.site ?? "url",
    input: account?.input ?? post?.url ?? link.url,
    link: post ? link : null,
    ...(account?.content ? { content: account.content } : {}),
  };
}

/** Whether more than one character came in at once: a paste, also over text that was there. */
export function isPaste(before: string, raw: string): boolean {
  const most = Math.min(before.length, raw.length);
  let start = 0;
  while (start < most && before[start] === raw[start]) start += 1;
  let end = 0;
  while (end < most - start && before[before.length - 1 - end] === raw[raw.length - 1 - end]) end += 1;
  return raw.length - start - end > 1;
}

/**
 * The field after `raw` was typed or pasted over `before`. A pasted link brings its own site. One that is typed stays as it
 * is typed, and `readField` says what it means so far: changing the text halfway would swallow the rest.
 */
export function typedInto(site: SiteId, before: string, raw: string): TakenField {
  const typed: TakenField = { site, input: raw, link: null };
  if (!isPaste(before, raw)) return typed;
  const share = shareLinkIn(raw);
  if (share) return shareField(share);
  if (site === "url") return typed;
  const link = readSharedLink(raw) ?? (/\s/.test(raw.trim()) ? findSharedLink(raw) : null);
  if (!link) return typed;
  if (link.post) return fieldOfLink(link);
  const followed = followLink(site, link.url);
  if (followed) return { site: followed.site, input: followed.account, link: null, ...(followed.content ? { content: followed.content } : {}) };
  const parsed = validateAccount(site, link.url);
  return parsed.ok ? { ...typed, input: parsed.account } : typed;
}

/** What the field means: a post's link that was typed by hand is one as much as a pasted one. */
export function readField(field: Field): Field {
  if (field.link || !linkUrl(field.input.trim()) || shareLinkIn(field.input)) return field;
  const link = readSharedLink(field.input);
  return link?.post ? (field.site === "url" ? { ...field, link } : fieldOfLink(link)) : field;
}

/** The link the field still has to ask its site about, or null. Only a share link holds a download up. */
export const linkToOpen = ({ input, link }: Field): { url: string; share: boolean } | null =>
  link ? (link.post && !link.account && link.name ? { url: link.post.url, share: false } : null) : linkUrl(input.trim()) ? unopened(input) : null;

/**
 * What a download of the link's one post asks for. A post of X goes by its id, any other by its address, into its
 * account's folder when the link names one. Null when the link is no post, or every post of its account is wanted.
 */
export function onePostOf(link: SharedLink | null, onlyPost: boolean): (Pick<JobSpec, "site" | "account"> & Partial<Pick<JobSpec, "postId" | "folder">>) | null {
  if (!link?.post || (!onlyPost && link.account)) return null;
  const { account, post } = link;
  if (account?.site === "x" && post.id) return { site: "x", account: account.input, postId: post.id };
  return { site: "url", account: post.url, folder: postFolderOf(link) };
}

/** The account behind a post, as a person would write it. */
export function personOf({ site, input }: { site: SiteId; input: string }): string {
  const { prefix } = siteDef(site);
  return prefix === "@" || prefix === "u/" ? `${prefix}${input}` : input;
}

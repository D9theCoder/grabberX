import { linkUrl } from "@grabberx/shared/lib/links";
import { findSharedLink, readSharedLink } from "@grabberx/shared/lib/shared-link";
import type { SharedLink } from "@grabberx/shared/lib/shared-link";
import { followLink, validateAccount } from "@grabberx/shared/lib/sites";
import type { SiteId } from "@grabberx/shared/lib/spec";

export interface TypedAccount {
  site: SiteId;
  account: string;
}

/** What the account field holds after `raw` was typed or pasted over `before`. A pasted link brings its own site. */
export function typedAccount(site: SiteId, before: string, raw: string): TypedAccount {
  // A paste arrives all at once; typing a link letter by letter must not switch sites halfway.
  const followed = raw.length - before.length > 1 ? followLink(site, raw) : null;
  if (followed) return followed;
  const parsed = site !== "url" && /[/.]/.test(raw) ? validateAccount(site, raw) : null;
  return { site, account: parsed?.ok ? parsed.account : raw };
}

/** Longer than this it is a page of text that happens to hold a link. */
const TEXT_MAX = 4000;

/** The link in what was pasted or dropped on the app, or null when there is none to download from. */
export function linkIn(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "" || trimmed.length > TEXT_MAX) return null;
  const found = findSharedLink(trimmed);
  if (found) return found.url;
  // "x.com/alice", as an address bar shows it. Any other word with a dot and a slash may be a path.
  const bare = !/\s/.test(trimmed) && linkUrl(trimmed) ? readSharedLink(trimmed) : null;
  return bare?.name ? bare.url : null;
}

/** What the Download form is filled in with for a link: one post, an account, or the page itself. */
export function accountOfLink(url: string): TypedAccount | null {
  const link: SharedLink | null = readSharedLink(url);
  if (!link) return null;
  if (link.post) return { site: "url", account: link.post.url };
  return link.account ? { site: link.account.site, account: link.account.input } : { site: "url", account: link.url };
}

/** Fills in the Download form when it is open already. */
export const DOWNLOAD_LINK_EVENT = "gather-download-link";

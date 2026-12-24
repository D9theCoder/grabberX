import { linkUrl } from "@grabberx/shared/lib/links";
import type { TypedAccount } from "@grabberx/shared/lib/own-files";
import { findSharedLink, readSharedLink } from "@grabberx/shared/lib/shared-link";
import type { SharedLink } from "@grabberx/shared/lib/shared-link";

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
  if (!link.account) return { site: "url", account: link.url };
  const { site, input, content } = link.account;
  return { site, account: input, ...(content ? { content } : {}) };
}

/** Fills in the Download form when it is open already. */
export const DOWNLOAD_LINK_EVENT = "gather-download-link";

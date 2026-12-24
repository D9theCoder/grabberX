import { linkUrl } from "@grabberx/shared/lib/links";
import { findSharedLink, readSharedLink } from "@grabberx/shared/lib/shared-link";
import { shareLinkIn } from "@grabberx/shared/lib/open-link";
import { fieldOfLink } from "@grabberx/shared/lib/typed-link";
import type { TakenField } from "@grabberx/shared/lib/typed-link";

/** Longer than this it is a page of text that happens to hold a link. */
const TEXT_MAX = 4000;

/** The link in what was pasted or dropped on the app, or null when there is none to download from. */
export function linkIn(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "" || trimmed.length > TEXT_MAX) return null;
  // A share link says less than any other, but it is what an app's Share button copied.
  const share = shareLinkIn(trimmed);
  if (share) return share;
  const found = findSharedLink(trimmed);
  if (found) return found.url;
  // "x.com/alice", as an address bar shows it. Any other word with a dot and a slash may be a path.
  const bare = !/\s/.test(trimmed) && linkUrl(trimmed) ? readSharedLink(trimmed) : null;
  return bare?.name ? bare.url : null;
}

/** What the Download form is filled in with for a link: one post, an account, or the page itself. */
export function accountOfLink(url: string): TakenField | null {
  const link = readSharedLink(url);
  return link ? fieldOfLink(link) : null;
}

/** Fills in the Download form when it is open already. */
export const DOWNLOAD_LINK_EVENT = "gather-download-link";

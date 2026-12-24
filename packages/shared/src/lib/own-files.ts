import { mediaKindOf } from "./media-types";
import { FOLDER_PATTERN, followLink, siteDef, validateAccount } from "./sites";
import { linkUrl } from "./links";
import { shareLinkIn, siteOfShare } from "./open-link";
import { readSharedLink } from "./shared-link";
import { isPaste } from "./typed-link";
import type { AccountSource } from "./gallery";
import type { FollowedLink } from "./sites";
import type { SiteId } from "./spec";

/** Files of the user's own, put into the library by hand on the PC or from a phone (ADR-45). */

/** The most one request carries: Next keeps at most 10 MB of a body, and a bigger file comes in parts. */
export const OWN_PART_BYTES = 8 * 1024 * 1024;
export const OWN_FILE_TYPES = ".jpg,.jpeg,.png,.webp,.gif,.mp4,.webm,.mov,.m4v";

const NAME_MAX = 150;
// What `parseRelativePath` refuses, so no added file is invisible in the gallery.
const FORBIDDEN = /[\\/:*?"<>|%\x00-\x1f\x7f]/g;
const DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** The name a file gets in the library. Null when it isn't a photo or video the library shows. */
export function ownFileName(raw: string): string | null {
  const name = raw.slice(Math.max(raw.lastIndexOf("/"), raw.lastIndexOf("\\")) + 1).trim();
  const kind = mediaKindOf(name);
  if (kind === null) return null;
  const dot = name.lastIndexOf(".");
  const base = name.slice(0, dot).replace(FORBIDDEN, "_").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, NAME_MAX).trimEnd();
  // "20231104_153000" is a camera's date and time, and would be read as the id of an X post from 2010.
  const camera = /^\d{5,14}_\d+$/.test(base) ? `${kind === "video" ? "VID" : "IMG"}_${base}` : base;
  const safe = camera === "" || DEVICE.test(camera.split(".")[0]!) ? `_${camera}` : camera;
  return `${safe}${name.slice(dot).toLowerCase()}`;
}

const FIRST_YEAR = Date.UTC(1990, 0, 1);
const DAY_MS = 24 * 3600_000;

/** When a file was made: what is saved inside it, else when it was last changed. A clock that was never set says nothing. */
export function ownFileTime(inside: number | null, modified: number, now: number): number {
  const real = (time: number | null): time is number => time !== null && Number.isFinite(time) && time >= FIRST_YEAR && time <= now + DAY_MS;
  return real(inside) ? inside : real(modified) ? modified : now;
}

/** One name for an account however it was written, so the same one is never in the library twice. */
export function accountIdentity({ site, account = "" }: AccountSource): string {
  const linked = followLink("x", account);
  const known = linked && linked.site !== "url" ? linked : site !== "url" ? { site, account } : null;
  if (known) return `${known.site}:${known.account.replace(/^@/, "").toLowerCase()}`;
  const url = linkUrl(account);
  if (!url) return `url:${account.toLowerCase()}`;
  return `url:${url.hostname.toLowerCase().replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "").toLowerCase()}${url.search}`;
}

/** Why a new folder can't have this name, while it is typed. The PC says the rest: whether it is taken or the app's own. */
export function ownFolderProblem(name: string): string | null {
  const folder = name.trim();
  return folder !== "" && (!FOLDER_PATTERN.test(folder) || folder.endsWith(".")) ? "Use 1–64 letters, numbers, dots, dashes or _." : null;
}

/** The account a link leads to, for a field that is about accounts: a post's link stands for whoever posted it. */
export function accountBehind(site: SiteId, raw: string): FollowedLink | null {
  const link = site === "url" ? null : readSharedLink(raw);
  if (link?.post && link.account) return { site: link.account.site, account: link.account.input };
  return followLink(site, raw);
}

export type TypedAccount = FollowedLink;

/** Whether an account field that is about accounts can be saved. A share link can: the PC opens it then. */
export const checkTyped = ({ site, account }: TypedAccount): ReturnType<typeof validateAccount> => {
  const share = shareLinkIn(account);
  return share ? { ok: true, account: share } : validateAccount(site, account);
};

/** What an account field holds after `raw` was typed or pasted over `before`. A pasted link brings its own site. */
export function typedAccount(site: SiteId, before: string, raw: string): TypedAccount {
  // A paste arrives all at once; typing a link letter by letter must not switch sites halfway.
  if (isPaste(before, raw)) {
    const share = shareLinkIn(raw);
    if (share) return { site: siteOfShare(share), account: share };
    const followed = accountBehind(site, raw);
    if (followed) return followed;
  }
  const parsed = site !== "url" && /[/.]/.test(raw) ? validateAccount(site, raw) : null;
  return { site, account: parsed?.ok ? parsed.account : raw };
}

/** An account as the messages call it: "@alice on X", or its address. */
export function accountName({ site, account = "" }: AccountSource): string {
  if (site === "url") return account;
  return siteDef(site).prefix === "@" ? `@${account} on ${siteDef(site).label}` : `${account} on ${siteDef(site).label}`;
}

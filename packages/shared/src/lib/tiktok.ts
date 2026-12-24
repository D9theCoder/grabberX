/** TikTok accounts were pasted links ("Other URL") before TikTok was a site of its own (ADR-46). What is on record stays. */
import type { AccountSource } from "./gallery";
import { linkUrl } from "./links";
import { folderNameFor, siteDef, siteForUrl, validateAccount } from "./sites";
import type { JobSpec } from "./spec";

/** The account whose profile a pasted link is, or null for anything else, such as one video. */
export function tiktokProfileOf({ site, account }: AccountSource): string | null {
  if (site !== "url" || !account || !linkUrl(account) || siteForUrl(account)?.id !== "tiktok") return null;
  const parsed = validateAccount("tiktok", account);
  return parsed.ok ? parsed.account : null;
}

/** The folder such an account got: "tiktok.com__alice". */
export const oldTikTokFolder = (account: string): string => folderNameFor({ site: "url", account: `https://www.tiktok.com/@${account}` });

/** The same for each address a profile's link can have: "tiktok.com__alice" and, shared from a phone's browser, "m.tiktok.com__alice". */
export const oldTikTokFolders = (account: string): string[] =>
  ["www", "m"].map((host) => folderNameFor({ site: "url", account: `https://${host}.tiktok.com/@${account}` }));

/** A recorded download of a pasted TikTok profile, as one of the account, in the folder it has always been in. */
export function modernSpec<T extends Pick<JobSpec, "site" | "account" | "folder">>(spec: T): T {
  const account = tiktokProfileOf(spec);
  return account === null ? spec : { ...spec, site: "tiktok", account, folder: folderNameFor(spec) };
}

/** The same for what a folder's account is remembered by. */
export function modernSource(source: AccountSource): AccountSource {
  const account = tiktokProfileOf(source);
  return account === null ? source : { ...source, site: "tiktok", account };
}

/** A new download of a pasted TikTok profile: the account by its username, in the folder of that name unless one was given. */
export function newTikTokSpec<T extends Pick<JobSpec, "site" | "account" | "folder">>(spec: T): T {
  const account = tiktokProfileOf(spec);
  if (account === null) return spec;
  const { folder, ...rest } = spec;
  // Phones and older forms name the folder after the link themselves.
  const chosen = folder?.trim() && folderNameFor(spec) !== folderNameFor({ site: "url", account: spec.account });
  return { ...rest, site: "tiktok", account, ...(chosen ? { folder } : {}) } as T;
}

/** An account as the pasted link it was, for a phone or a PC from before TikTok was a site. */
export function linkedSpec<T extends Pick<JobSpec, "site" | "account" | "folder">>(spec: T): T {
  return spec.site === "tiktok" ? { ...spec, site: "url", account: siteDef("tiktok").urlFor(spec.account), folder: folderNameFor(spec) } : spec;
}

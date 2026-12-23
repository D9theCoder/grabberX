/** Singles: the one folder for links that gave a single file, so each doesn't take an account's place (ADR-44). */
import { linkUrl } from "./links";
import { readSharedLink } from "./shared-link";
import { folderNameFor } from "./sites";
import type { JobSpec } from "./spec";

export const SINGLES_FOLDER = "Singles";
export const isSinglesFolder = (folder: string): boolean => folder.toLowerCase() === SINGLES_FOLDER.toLowerCase();

/** What a file in Singles shows of where it came from. */
export interface SingleInfo {
  title: string;
  /** The website, such as "example.com". */
  site: string;
}

/**
 * Whether a run's file may go to Singles: a link to a website without profiles grabberX knows, in the folder grabberX
 * named after it. A folder the user named stays theirs, and a post of X, Instagram, TikTok, Pixiv, Reddit or Bluesky
 * belongs to its account, even when it is the account's only one.
 */
export function mayBeSingle(spec: Pick<JobSpec, "site" | "account" | "folder">): boolean {
  if (spec.site !== "url" || readSharedLink(spec.account)?.name !== null) return false;
  const own = folderNameFor({ site: "url", account: spec.account });
  return folderNameFor(spec).toLowerCase() === own.toLowerCase();
}

export const siteNameOf = (url: string): string => linkUrl(url)?.hostname.toLowerCase().replace(/^www\./, "") ?? "";

/** A file's name as a title: no extension, and spaces where a page had put something else. */
export function singleTitle(name: string): string {
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const words = /\s/.test(base) ? base : base.replace(/[_+]+/g, " ").replace(/(\p{L})-(?=\p{L})/gu, "$1 ");
  return words.trim() || name;
}

/** One folder that holds a single file, for the list shown before anything moves. */
export interface TidyItem {
  folder: string;
  title: string;
  site: string;
  bytes: number;
}

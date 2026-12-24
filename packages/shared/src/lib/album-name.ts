import { isSinglesFolder } from "./singles";
import { baseOfDisambiguated } from "./site-split";
import { siteDef } from "./sites";
import type { SiteId } from "./spec";

/** What an album is called where albums are listed: its account's name, with a short tag for the website (ADR-49). */

export interface NamedAlbum {
  folder: string;
  /** Where its posts are from, as recorded. Never read off the folder's name. */
  site?: SiteId;
  /** The account's username, where it is known. */
  account?: string;
}

const SITE_TAGS: Record<SiteId, string> = {
  x: "X",
  instagram: "IG",
  tiktok: "TikTok",
  bluesky: "Bluesky",
  pixiv: "Pixiv",
  reddit: "Reddit",
  url: "Other",
};

/** The tag, or undefined where nothing says the website or where the files are from many. */
export const siteTagOf = ({ folder, site }: Pick<NamedAlbum, "folder" | "site">): string | undefined =>
  site === undefined || (site === "url" && isSinglesFolder(folder)) ? undefined : SITE_TAGS[site];

/**
 * "alice" for the folder "alice_instagram", which grabberX named so because another alice was there first. Only where
 * that is known to be alice's: an account can really be called alice_instagram. "alice_instagram_2" stays whole, as two
 * albums that look the same can't be told apart.
 */
export function albumName({ folder, site, account }: NamedAlbum): string {
  if (site === undefined || account === undefined) return folder;
  const base = baseOfDisambiguated(folder, site);
  return base?.toLowerCase() === account.toLowerCase() && folder.length === account.length + site.length + 1 ? account : folder;
}

/** What a screen reader says of it: the folder, which no other album has, and the website. */
export const spokenAlbum = (album: NamedAlbum): string => (siteTagOf(album) === undefined ? album.folder : `${album.folder}, ${siteDef(album.site!).label}`);

/** Whether a search finds it. Both names do: the folder's, and the account's. */
export function isAlbumNamed(album: NamedAlbum, typed: string): boolean {
  const wanted = typed.trim().toLowerCase();
  return album.folder.toLowerCase().includes(wanted) || (album.account?.toLowerCase().includes(wanted) ?? false);
}

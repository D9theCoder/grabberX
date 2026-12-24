import { expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { albumName, isAlbumNamed, siteTagOf, spokenAlbum } from "./album-name";
import { disambiguatedFolderName } from "./site-split";
import { SITE_IDS } from "./spec";

const NAMED_SITES = SITE_IDS.filter((site) => site !== "url");
const username = fc.stringMatching(/^[a-zA-Z0-9_]{1,24}$/);
const site = fc.constantFrom(...NAMED_SITES);

holds("a folder grabberX named after an account and its site shows the account, and a search finds it by both names", [username, site], (account, from) => {
  const album = { folder: disambiguatedFolderName(account, from, new Set()), site: from, account };
  expect(albumName(album)).toBe(account);
  expect(siteTagOf(album)).toBeTruthy();
  for (const typed of [account, album.folder, ` ${album.folder.toUpperCase()} `]) expect(isAlbumNamed(album, typed)).toBe(true);
  expect(spokenAlbum(album).startsWith(`${album.folder}, `)).toBe(true);
});

holds("a name that only looks like grabberX's own is left whole", [username, site, fc.option(username, { nil: undefined })], (base, from, account) => {
  const folder = `${base}_${from}`;
  // Someone is really called that, or nobody knows whose it is.
  expect(albumName({ folder, site: from, account: folder })).toBe(folder);
  expect(albumName({ folder, site: from })).toBe(folder);
  expect(albumName({ folder, account: base })).toBe(folder);
  if (account?.toLowerCase() !== base.toLowerCase()) expect(albumName({ folder, site: from, account })).toBe(folder);
});

holds("two accounts never look the same, whatever folders they are in", [fc.tuple(username, site, fc.boolean()), fc.tuple(username, site, fc.boolean())], (one, other) => {
  const [first, second] = [one, other].map(([account, from, suffixed]) => ({ account, site: from, folder: suffixed ? disambiguatedFolderName(account, from, new Set()) : account }));
  if (first!.site === second!.site && first!.account.toLowerCase() === second!.account.toLowerCase()) return;
  expect([albumName(first!), siteTagOf(first!)]).not.toEqual([albumName(second!), siteTagOf(second!)]);
});

holds("the site's tag comes from what is recorded, never from the folder's name", [fc.string({ maxLength: 40 })], (folder) => {
  expect(siteTagOf({ folder })).toBeUndefined();
  for (const from of NAMED_SITES) expect(siteTagOf({ folder, site: from })).toBe(siteTagOf({ folder: "alice", site: from }));
});

import { describe } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { jobSpec, namedSite, pageUrl, profile } from "@grabberx/shared/testing/arbitraries";
import { countsRequests, siteKey } from "./request-site";
import { findSharedLink, isPostLinkRun, postFolderOf, readSharedLink } from "./shared-link";
import { isSinglesFolder, mayBeSingle, siteNameOf, singleTitle, SINGLES_FOLDER } from "./singles";
import { disambiguatedFolderName, splitTargetProblem } from "./site-split";
import { FOLDER_PATTERN, folderNameFor, followLink, siteDef, siteForUrl, validateAccount } from "./sites";
import { SITE_IDS } from "./spec";
import { jobSpecSchema } from "./spec-schema";

const text = fc.string({ unit: "grapheme", maxLength: 60 });
const PAGES = "i home search hashtag notifications explore settings status intent share login signup p reel reels stories accounts".split(" ");
const isFolder = (name: string) => FOLDER_PATTERN.test(name) && !name.endsWith(".");

/** A post of a site whose posts belong to accounts. */
const post = fc
  .tuple(profile, fc.stringMatching(/^[1-9]\d{17}$/), fc.stringMatching(/^[A-Za-z0-9_-]{5,12}$/), fc.constantFrom("", "?s=20&t=abc", "#m"))
  .map(([{ site, account }, id, code, end]) => {
    const path = {
      x: `https://x.com/${account}/status/${id}`,
      instagram: `https://www.instagram.com/p/${code}/`,
      tiktok: `https://www.tiktok.com/@${account}/video/${id}`,
      bluesky: `https://bsky.app/profile/${account}/post/${code}`,
      pixiv: `https://www.pixiv.net/en/artworks/${id.slice(0, 9)}`,
      reddit: `https://www.reddit.com/r/pics/comments/${code}/title/`,
    }[site];
    return { site, account, url: path + end };
  })
  .filter(({ site, account }) => site !== "x" || !PAGES.includes(account));

describe("accounts and links", () => {
  holds("an account that is accepted is found again in its own address", [fc.oneof(profile, fc.tuple(namedSite, fc.oneof(text, fc.constantFrom(...PAGES, ".", "..", "..."))).map(([site, account]) => ({ site, account })))], ({ site, account }) => {
    const first = validateAccount(site, account);
    if (!first.ok) return;
    const again = validateAccount(site, siteDef(site).urlFor(first.account));
    return again.ok && again.account === first.account;
  }, { runs: 400 });

  holds("a pasted profile link gives the same account as the bare name, with or without its scheme", [profile, fc.constantFrom("", "https://")], ({ site, account }, scheme) => {
    if (!validateAccount(site, account).ok) return;
    const url = siteDef(site).urlFor(account).replace("https://", scheme);
    const followed = followLink("x", url);
    return followed?.site === site && followed.account === account && validateAccount(site, url).ok;
  });

  holds("a folder name is always one the PC accepts, whatever it is made from", [fc.constantFrom(...SITE_IDS), fc.oneof(text, pageUrl), fc.option(text, { nil: undefined })], (site, account, folder) =>
    isFolder(folderNameFor({ site, account, folder })), { runs: 300 });

  holds("a site's own page keeps that site's request limit when it is pasted as a link", [profile], ({ site, account }) => {
    const account_ = siteDef(site).urlFor(account);
    return siteKey({ site: "url", account: account_ }) === site && countsRequests(site) === (site !== "bluesky" && site !== "tiktok") && siteForUrl(account_)?.parallel === siteDef(site).parallel;
  });

  holds("reading a shared link twice changes nothing, and it drops what follows the page", [fc.oneof(post.map(({ url }) => url), pageUrl, text)], (raw) => {
    const link = readSharedLink(raw);
    if (!link) return;
    if (link.name && /[?#]/.test(link.url)) return false;
    return JSON.stringify(readSharedLink(link.url)) === JSON.stringify(link);
  }, { runs: 200 });

  holds("a post is found among an app's own words, and it is one post, not its account", [post, fc.constantFrom("Look: ", "“", "(", ""), fc.constantFrom("", ".", ")", "”", " and more")], ({ url }, before, after) => {
    const link = findSharedLink(`${before}${url}${after}`);
    return link?.post != null && isPostLinkRun({ site: "url", account: link.post.url }) && isFolder(postFolderOf(link));
  });

  holds("everything the form accepts is a download the PC accepts", [jobSpec], (spec) => jobSpecSchema.safeParse(spec).success);
});

describe("Singles", () => {
  holds("a post of a site with accounts never goes to Singles", [post, fc.option(fc.constantFrom("mine", "Singles"), { nil: undefined })], ({ url }, folder) => !mayBeSingle({ site: "url", account: url, folder }));
  holds("nor does an account of any named site", [profile], ({ site, account }) => !mayBeSingle({ site, account }) && !mayBeSingle({ site: "url", account: siteDef(site).urlFor(account) }));
  holds("another website's page does, unless the user named its folder", [pageUrl], (account) =>
    mayBeSingle({ site: "url", account }) && !mayBeSingle({ site: "url", account, folder: "my_own_name" }) && siteNameOf(account).endsWith(".example"));
  holds("a title is never empty", [fc.string({ unit: "grapheme", minLength: 1, maxLength: 80 }), fc.constantFrom("", ".mp4", ".jpg")], (name, end) => singleTitle(name + end) !== "");
  holds("the folder is known whatever its case", [fc.constantFrom("singles", "SINGLES", SINGLES_FOLDER)], (name) => isSinglesFolder(name) && isFolder(name));
});

describe("a folder for each site", () => {
  const names = fc.array(fc.stringMatching(/^[A-Za-z]{1,3}(_x|_instagram(_2)?)?$/), { maxLength: 12 });
  holds("a new folder's name is free, valid, and stays so in Windows, which ignores case", [fc.oneof(text, fc.stringMatching(/^[A-Za-z]{1,3}$/), fc.stringMatching(/^a{60,70}\.+$/)), fc.constantFrom(...SITE_IDS), names], (base, site, taken) => {
    const name = disambiguatedFolderName(base, site, new Set(taken));
    return isFolder(name) && !taken.some((other) => other.toLowerCase() === name.toLowerCase()) && splitTargetProblem(name, base === name ? "" : base) === null;
  }, { runs: 300 });
});

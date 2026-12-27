import { describe } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { profile } from "@grabberx/shared/testing/arbitraries";
import { missedPostEntries, isListEnd, missedPostsInLog, newestListedIn, postInfoOf } from "./post-info";
import { archiveEntrySite } from "./site-split";
import { siteDef } from "./sites";
import { DEFAULT_ADVANCED } from "./spec";
import { archiveTipFromEntries, checkpointFromIso, cutoffOf, cutoffSetting, cutoffSiteOf, isDateCutoff, minPostId, postFilterFlagsFor, postTimesFromEntries, tipForSpec } from "./twitter-id";
import type { CutoffSite } from "./twitter-id";

/** How each site makes an id out of the moment a post is made: its time above, a counter below. */
const ID_OF = {
  x: (ms: number, low: number) => ((BigInt(ms) - BigInt("1288834974657")) << BigInt(22)) | BigInt(low),
  instagram: (ms: number, low: number) => ((BigInt(ms) - BigInt("1314220021721")) << BigInt(23)) | BigInt(low),
  tiktok: (ms: number, low: number) => (BigInt(Math.floor(ms / 1000)) << BigInt(32)) | BigInt(low),
};
const datedSite = fc.constantFrom("x" as const, "instagram" as const, "tiktok" as const);
const moment = fc.integer({ min: Date.UTC(2017, 0, 1), max: Date.UTC(2026, 11, 1) });
const low = fc.integer({ min: 0, max: 2 ** 22 - 1 });
const max = (ids: bigint[]) => ids.reduce((a, b) => (b > a ? b : a)).toString();

describe("where an update stops", () => {
  holds("a post made after a run began is always newer than the point that run leaves", [datedSite, moment, fc.nat(1e9), low], (site, began, later, bits) =>
    ID_OF[site](began + later, bits) > BigInt(checkpointFromIso(site, new Date(began).toISOString())!), { runs: 500 });

  holds("so is one the site shows up to five minutes late, or whose clock is behind the PC's", [datedSite, moment, fc.integer({ min: 0, max: 5 * 60_000 }), low], (site, began, late, bits) =>
    ID_OF[site](began - late, bits) >= BigInt(checkpointFromIso(site, new Date(began).toISOString())!), { runs: 500 });

  holds("a site without ids gets two days of slack", [fc.constantFrom("bluesky" as const, "reddit" as const), moment], (site, began) =>
    Number(checkpointFromIso(site, new Date(began).toISOString())) * 1000 <= began - 2 * 86_400_000);

  holds("the archive's newest post is its highest id, and a repost never counts as the account's own", [
    fc.array(fc.tuple(fc.bigInt({ min: BigInt(1), max: BigInt(2) ** BigInt(63) }), fc.boolean(), fc.bigInt({ min: BigInt(1), max: BigInt(2) ** BigInt(63) })), { minLength: 1, maxLength: 20 }),
    fc.array(fc.bigInt({ min: BigInt(1), max: BigInt(2) ** BigInt(63) }), { maxLength: 8 }),
  ], (tweets, instagram) => {
    const entries = [...tweets.map(([id, repost, repostId]) => `twitter${id}_${repost ? repostId : 0}_1`), ...instagram.map((id) => `instagram${id}`), "pixiv_junk", "nonsense"];
    const tip = archiveTipFromEntries(entries)!;
    const own = tweets.filter(([, repost]) => !repost).map(([id]) => id);
    return (
      tip.tweetId === (own.length ? max(own) : undefined) &&
      tip.timelineId === max(tweets.flatMap(([id, repost, repostId]) => (repost ? [id, repostId] : [id]))) &&
      tip.instagramId === (instagram.length ? max(instagram) : undefined) &&
      tip.pixivId === undefined
    );
  });

  holds("the older of two points wins, compared as numbers and not as text", [fc.bigInt({ min: BigInt(0), max: BigInt(10) ** BigInt(25) }), fc.bigInt({ min: BigInt(0), max: BigInt(10) ** BigInt(25) })], (a, b) =>
    minPostId(`${a}`, `${b}`) === `${a < b ? a : b}` && minPostId(undefined, `${b}`) === `${b}` && minPostId("not an id", undefined) === undefined);

  holds("the setting that carries a point is the one the command reads", [profile, fc.boolean(), fc.stringMatching(/^[1-9]\d{5,18}$/)], ({ site, account }, pasted, cutoff) => {
    const spec = pasted ? { site: "url" as const, account: siteDef(site).urlFor(account) } : { site, account };
    const advanced = { ...DEFAULT_ADVANCED, ...cutoffSetting(spec, cutoff) };
    return cutoffSiteOf(spec) === site && cutoffOf({ ...spec, advanced }) === cutoff;
  });

  holds("what gallery-dl evaluates as Python holds nothing but digits from outside", [fc.string({ maxLength: 20 }), fc.constantFrom<CutoffSite>("x", "instagram", "fapello", "pixiv", "tiktok", "bluesky", "reddit")], (cutoff: string, site: CutoffSite) => {
    let flags: string[];
    try {
      flags = postFilterFlagsFor(site, cutoff);
    } catch {
      return !/^\d+$/.test(cutoff);
    }
    return /^\d+$/.test(cutoff) && flags.at(-1)!.includes(cutoff);
  }, { examples: [["1) or __import__('os').system('x') or (1", "x"], ["123", "x"], ["", "pixiv"]] });

  holds("listings in another order never get a point to stop at", [fc.stringMatching(/^[a-z]{3,10}$/)], (name) =>
    [`https://x.com/${name}/likes`, `https://x.com/i/bookmarks`, `https://www.reddit.com/user/${name}/?sort=top`, `https://www.reddit.com/r/${name}/`, `https://www.tiktok.com/@${name}/reposts`, `https://${name}.example/a`, "not a link"]
      .every((account) => cutoffSiteOf({ site: "url", account }) === null) && !isDateCutoff(null));
});

describe("a TikTok post that couldn't be had", () => {
  const id = fc.tuple(moment, low).map(([ms, bits]) => ID_OF.tiktok(ms, bits).toString());

  holds("is noted down as TikTok's, and is never taken for a post that is here", [id, moment], (post, at) => {
    const entries = missedPostEntries(post, at);
    return entries.every((entry, index) => archiveEntrySite(entry) === "tiktok" && new RegExp(`^tiktokmissed_\\d+_${["images", "videos"][index]}_1_\\d+_0$`).test(entry)) &&
      archiveTipFromEntries(entries) === undefined && postTimesFromEntries(entries).length === 0 &&
      missedPostEntries(post, at + 5000, entries.slice(1)).length === 1 && missedPostEntries(post, at + 5000, entries).length === 0;
  });

  holds("is read from the log with every other, and nothing else is", [fc.array(id, { minLength: 1, maxLength: 9 }), fc.string({ maxLength: 40 }), id], (posts, other, newest) => {
    const line = `[grabberX][info] The newest post is ${newest}`;
    const log = [`x ${other}`, line, `[grabberX][info] Posts to try again: ${posts.join(" ")}`, `[tiktok][error] Posts to try again: ${newest}`].join("\n");
    return missedPostsInLog(log).join() === [...new Set(posts)].join() && newestListedIn(line) === newest && newestListedIn(`[2/4] ${line}`) === newest && newestListedIn(`x ${line}`) === undefined &&
      isListEnd("[3/4] [grabberX][info] Every post was looked at") && ![line, `x ${other} [grabberX][info] Every post was looked at`].some(isListEnd);
  });

  holds("one that came out after the stop goes through gallery-dl's own filter too, however early it was uploaded", [id], (since) =>
    postFilterFlagsFor("tiktok", since).at(-1)!.includes(`> ${BigInt(since) >> BigInt(32)} or abort()`));
});

describe("what a file's name says of its post", () => {
  holds("the date is the one in the id, and the id begins the name", [datedSite, moment, low, fc.integer({ min: 1, max: 40 })], (site, ms, bits, part) => {
    const id = ID_OF[site](ms, bits).toString();
    const name = { x: `${id}_${part}.jpg`, instagram: `${id}_${id}.jpg`, tiktok: `${id}_${part} a title.jpg` }[site];
    const info = postInfoOf(name, site)!;
    return info.id === id && Math.abs(info.date!.getTime() - ms) < 1000 && name.startsWith(info.id);
  }, { runs: 300 });

  holds("a name of another site is never read as an X post", [moment, low, fc.constantFrom("instagram" as const, "pixiv" as const, "reddit" as const, "bluesky" as const, "url" as const)], (ms, bits, site) =>
    !postInfoOf(`${ID_OF.x(ms, bits)}_1.jpg`, site)?.url?.includes("x.com"));

  holds("the pace of an account comes from one site's newest posts, newest first", [fc.array(moment, { minLength: 1, maxLength: 30 }), fc.nat(5)], (times, others) => {
    const read = postTimesFromEntries([...times.map((ms) => `twitter${ID_OF.x(ms, 0)}_0_1`), ...Array.from({ length: Math.min(others, new Set(times).size - 1) }, (_, at) => `instagram${ID_OF.instagram(times[0]! + at, 1)}`)]);
    return JSON.stringify(read) === JSON.stringify([...new Set(times)].sort((a, b) => b - a));
  });

  holds("a post's point comes from the archive of its own site, reposts only when they are downloaded", [profile, fc.boolean()], ({ site, account }, retweets) => {
    const tip = { tweetId: "1", timelineId: "2", instagramId: "3", pixivId: "4", tiktokId: "5" };
    const expected = { x: retweets ? "2" : "1", instagram: "3", pixiv: "4", tiktok: "5", bluesky: undefined, reddit: undefined }[site];
    return tipForSpec({ site, account, advanced: { ...DEFAULT_ADVANCED, retweets } }, tip) === expected;
  });
});

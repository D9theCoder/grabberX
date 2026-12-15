import { describe, expect, it } from "vitest";
import { DEFAULT_ADVANCED } from "./spec";
import type { JobSpec } from "./spec";
import {
  archiveTipFromEntries,
  checkpointFromIso,
  cutoffSiteOf,
  minPostId,
  parseTwitterArchiveEntry,
  postFilterFlagsFor,
  snowflakeIdFromIso,
  tipForSpec,
} from "./twitter-id";

const ISO = "2026-11-10T14:44:07.000Z";

describe("parseTwitterArchiveEntry", () => {
  it.each([
    ["twitter2120165612320411776_0_2", { tweetId: BigInt("2120165612320411776"), retweetId: BigInt(0) }],
    ["twitter1500000000000000000_2120165612320411776_1", { tweetId: BigInt("1500000000000000000"), retweetId: BigInt("2120165612320411776") }],
    ["instagram4028604394690902491", null],
    ["bunkrAhgsJLvT_V9lN3nO8", null],
    ["twitter_bad", null],
  ])("reads %s", (entry, parsed) => {
    expect(parseTwitterArchiveEntry(entry)).toEqual(parsed);
  });
});

describe("archiveTipFromEntries", () => {
  it("compares 64-bit snowflake IDs numerically rather than lexicographically", () => {
    const ids = ["999", "2120165612320411776", "2120165612320411775", "2120165612320411777"];
    expect(archiveTipFromEntries(ids.map((id) => `twitter${id}_0_1`))).toEqual({
      tweetId: "2120165612320411777",
      timelineId: "2120165612320411777",
    });
  });

  it("tracks X, Instagram, Fapello, and Pixiv tips independently in one archive", () => {
    const tip = archiveTipFromEntries([
      "twitter2000000000000000000_0_1",
      "twitter1500000000000000000_2100000000000000000_1",
      "instagram999",
      "instagram4033139353696657192",
      "fapellophoto_takomayuyi_999",
      "fapellovideo_takomayuyi_2466",
      "pixiv987654321_p0.jpg",
      "pixiv999_p0.jpg",
      "bunkrAhgsJLvT_V9lN3nO8",
    ]);
    expect(tip).toEqual({
      tweetId: "2000000000000000000",
      timelineId: "2100000000000000000",
      instagramId: "4033139353696657192",
      fapelloId: "2466",
      pixivId: "987654321",
    });
  });

  it("returns undefined when no cutoff-capable entries are present", () => {
    expect(archiveTipFromEntries([])).toBeUndefined();
    expect(archiveTipFromEntries(["bunkrAhgsJLvT_V9lN3nO8"])).toBeUndefined();
  });
});

describe("cutoffSiteOf", () => {
  it.each<[JobSpec["site"], string, ReturnType<typeof cutoffSiteOf>]>([
    ["x", "alice", "x"],
    ["instagram", "alice", "instagram"],
    ["pixiv", "12345", "pixiv"],
    ["url", "https://fapello.com/takomayuyi/", "fapello"],
    ["url", "https://www.instagram.com/alice/", "instagram"],
    ["url", "https://x.com/alice/media", "x"],
    ["url", "https://bunkr.cr/a/AhgsJLvT", null],
    // Not newest first, so an update there would miss files.
    ["url", "https://x.com/alice/likes", null],
    ["url", "https://x.com/i/bookmarks", null],
    ["url", "https://bsky.app/profile/alice/likes", null],
    ["url", "https://www.reddit.com/user/alice/submitted/?sort=top", null],
    ["url", "https://www.tiktok.com/@alice/reposts", null],
  ])("reads %s %s as %s", (site, account, expected) => {
    expect(cutoffSiteOf({ site, account })).toBe(expected);
  });
});

describe("tipForSpec", () => {
  const tip = { tweetId: "2100", timelineId: "2200", instagramId: "4033", fapelloId: "2466", pixivId: "9876" };

  it.each<[JobSpec["site"], string, boolean, string | undefined]>([
    ["x", "a", false, "2100"],
    ["x", "a", true, "2200"],
    ["instagram", "a", false, "4033"],
    ["url", "https://fapello.com/a/", false, "2466"],
    ["pixiv", "12", false, "9876"],
    ["reddit", "a", false, undefined],
  ])("picks %s %s (retweets %s) from a mixed archive tip", (site, account, retweets, expected) => {
    expect(tipForSpec({ site, account, advanced: { ...DEFAULT_ADVANCED, retweets } }, tip)).toBe(expected);
  });
});

describe("postFilterFlagsFor", () => {
  it.each([
    ["x", "123", ["-o", "extractor.twitter.pinned=false", "--post-filter", "int(retweet_id or tweet_id) > 123 or abort()"]],
    ["instagram", "456", ["--post-filter", "locals().get('pinned') or int(locals().get('post_id') or media_id) > 456 or abort()"]],
    ["fapello", "2466", ["--post-filter", "int(id) > 2466 or terminate()"]],
    ["pixiv", "999", ["--post-filter", "int(id) > 999 or abort()"]],
  ] as const)("stops %s at the post level", (site, id, flags) => {
    expect(postFilterFlagsFor(site, id)).toEqual(flags);
  });
});

describe("snowflakeIdFromIso and checkpointFromIso", () => {
  it("converts an ISO timestamp into a Twitter or Instagram snowflake floor with buffer", () => {
    const exact = BigInt(snowflakeIdFromIso(ISO, 0)!);
    expect(exact <= BigInt("2120165612320411776")).toBe(true);
    expect(BigInt(snowflakeIdFromIso(ISO)!) < exact).toBe(true);
    expect(BigInt(checkpointFromIso("instagram", ISO)!) > BigInt(0)).toBe(true);
    expect(checkpointFromIso("fapello", ISO)).toBeUndefined();
    expect(checkpointFromIso("pixiv", ISO)).toBeUndefined();
  });

  it.each(["not-a-date", "2010-01-01T00:00:00.000Z"])("has none for %s", (date) => {
    expect(snowflakeIdFromIso(date)).toBeUndefined();
  });
});

describe("minPostId", () => {
  it.each([
    ["2120165612320411777", "2120165612320411776", "2120165612320411776"],
    ["999", "2120165612320411776", "999"],
    [undefined, "123", "123"],
    ["123", undefined, "123"],
    [undefined, undefined, undefined],
  ])("takes the smaller of %s and %s", (a, b, smaller) => {
    expect(minPostId(a, b)).toBe(smaller);
  });
});

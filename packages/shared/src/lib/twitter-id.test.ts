import { describe, expect, it } from "vitest";
import type { JobSpec } from "./spec";
import { archiveTipFromEntries, checkpointFromIso, cutoffSiteOf, postFilterFlagsFor, snowflakeIdFromIso } from "./twitter-id";

const ISO = "2026-11-10T14:44:07.000Z";

describe("archiveTipFromEntries", () => {
  it("converts a time into a floor for X and Instagram, and has none without entries", () => {
    expect(archiveTipFromEntries([])).toBeUndefined();
    expect(archiveTipFromEntries(["bunkrAhgsJLvT_V9lN3nO8"])).toBeUndefined();

    const exact = BigInt(snowflakeIdFromIso(ISO, 0)!);
    expect(exact <= BigInt("2120165612320411776")).toBe(true);
    expect(BigInt(snowflakeIdFromIso(ISO)!) < exact).toBe(true);
    expect(BigInt(checkpointFromIso("instagram", ISO)!) > BigInt(0)).toBe(true);
    expect(checkpointFromIso("fapello", ISO)).toBeUndefined();
    expect(checkpointFromIso("pixiv", ISO)).toBeUndefined();
  });
});

describe("cutoffSiteOf", () => {
  it.each<[JobSpec["site"], string, ReturnType<typeof cutoffSiteOf>]>([
    ["x", "alice", "x"],
    ["instagram", "alice", "instagram"],
    ["pixiv", "12345", "pixiv"],
    ["url", "https://bsky.app/profile/alice/likes", null],
  ])("reads %s %s as %s", (site, account, expected) => {
    expect(cutoffSiteOf({ site, account })).toBe(expected);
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
  it.each(["not-a-date", "2010-01-01T00:00:00.000Z"])("has none for %s", (date) => {
    expect(snowflakeIdFromIso(date)).toBeUndefined();
  });
});

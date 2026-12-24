import { describe, expect, it } from "vitest";
import {
  archiveEntrySite,
  classifyFileSite,
  disambiguatedFolderName,
  extractArchiveSiteIds,
  sidecarCategorySite,
  siteOfSpec,
} from "./site-split";
import { DEFAULT_ADVANCED } from "./spec";
import type { JobSpec } from "./spec";

const spec = (site: JobSpec["site"], account: string): JobSpec => ({
  site,
  account,
  media: "all",
  layout: { kind: "byType" },
  advanced: { ...DEFAULT_ADVANCED },
  simulate: false,
});

const EMPTY_IDS = extractArchiveSiteIds([]);

describe("siteOfSpec", () => {
  it("maps gallery-dl's archive entries, sidecars and links to grabberX's sites", () => {
    expect(siteOfSpec(spec("x", "alice"))).toBe("x");
    expect(siteOfSpec(spec("instagram", "alice"))).toBe("instagram");
    expect(siteOfSpec(spec("url", "https://www.instagram.com/alice/"))).toBe("instagram");
    expect(siteOfSpec(spec("url", "https://x.com/alice/status/1234567890123456789"))).toBe("x");
    expect(siteOfSpec(spec("url", "https://example.com/gallery"))).toBe("url");

    expect(archiveEntrySite("twitter1800000000000000001_1")).toBe("x");
    expect(archiveEntrySite("instagram3400000000000000001")).toBe("instagram");
    expect(archiveEntrySite("bluesky3kabc123_1")).toBe("bluesky");
    expect(archiveEntrySite("pixiv12345678_0")).toBe("pixiv");
    expect(archiveEntrySite("redditabc123_1")).toBe("reddit");
    expect(archiveEntrySite("tiktok7300000000000000001_1")).toBe("tiktok");
    expect(archiveEntrySite("tiktokstory_7300000000000000001_0_")).toBe("tiktok");
    expect(archiveEntrySite("instagramstory_3400000000000000001")).toBe("instagram");
    expect(archiveEntrySite("fapellophoto_user_12345")).toBe("url");
    expect(archiveEntrySite("unknown_1")).toBeNull();

    expect(sidecarCategorySite("twitter")).toBe("x");
    expect(sidecarCategorySite("Instagram")).toBe("instagram");
    expect(sidecarCategorySite("bluesky")).toBe("bluesky");
    expect(sidecarCategorySite("tiktok")).toBe("tiktok");
    expect(sidecarCategorySite("other")).toBeNull();
  });
});

describe("disambiguatedFolderName", () => {
  it("appends _<site> and increments a counter when taken", () => {
    expect(disambiguatedFolderName("alice", "instagram", new Set(["alice"]))).toBe("alice_instagram");
    expect(
      disambiguatedFolderName("alice", "instagram", new Set(["alice", "alice_instagram"])),
    ).toBe("alice_instagram_2");
    expect(
      disambiguatedFolderName("Alice", "instagram", new Set(["alice", "ALICE_INSTAGRAM"])),
    ).toBe("Alice_instagram_2");
  });
});

describe("classifyFileSite", () => {
  const candidates = ["x", "instagram"] as const;

  it("tells a file's site by its sidecar, its archive entry or its name, and says so when it can't", () => {
    expect(classifyFileSite("ambiguous.jpg", candidates, EMPTY_IDS, "instagram")).toBe("instagram");

    const archiveIds = extractArchiveSiteIds([
      "twitter1800000000000000001_1",
      "instagram3400000000000000001",
      "instagram3400000000000000002_3400000000000000003",
    ]);

    expect(classifyFileSite("1800000000000000001_1.jpg", candidates, archiveIds)).toBe("x");
    expect(classifyFileSite("3400000000000000001.mp4", candidates, archiveIds)).toBe("instagram");
    expect(classifyFileSite("3400000000000000002_3400000000000000003.jpg", candidates, archiveIds)).toBe("instagram");

    expect(classifyFileSite("1800000000000000001_1.jpg", candidates, EMPTY_IDS)).toBe("x");
    expect(classifyFileSite("3400000000000000001.jpg", candidates, EMPTY_IDS)).toBe("instagram");
    expect(classifyFileSite("3400000000000000002_3400000000000000003.jpg", candidates, EMPTY_IDS)).toBe("instagram");

    expect(classifyFileSite("12345678_p0.png", ["x", "pixiv"], EMPTY_IDS)).toBe("pixiv");
    expect(classifyFileSite("2025-05-01T12-00-00_3kabcdef23456_1.jpg", ["x", "bluesky"], EMPTY_IDS)).toBe("bluesky");
    expect(classifyFileSite("reddit_abc123_1.jpg", ["x", "reddit"], EMPTY_IDS)).toBe("reddit");
    const ttIds = extractArchiveSiteIds(["tiktok7312345678901234567_1_", "tiktokstory_7312345678901234568_0_", "tiktok6800000000000000001_0_abc"]);
    expect(classifyFileSite("7312345678901234567.mp4", ["x", "tiktok"], ttIds)).toBe("tiktok");
    expect(classifyFileSite("7312345678901234568 a story.mp4", ["instagram", "tiktok"], ttIds)).toBe("tiktok");
    expect(classifyFileSite("6800000000000000001 @alice [abc].jpg", ["x", "tiktok"], ttIds)).toBe("tiktok");

    expect(classifyFileSite("random_photo.jpg", candidates, EMPTY_IDS)).toBeNull();
    // Single 19-digit ID without archive match is ambiguous between Instagram and TikTok.
    expect(classifyFileSite("7312345678901234567.mp4", ["instagram", "tiktok"], EMPTY_IDS)).toBeNull();
  });
});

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
  it("returns named sites directly and infers known URL hosts", () => {
    expect(siteOfSpec(spec("x", "alice"))).toBe("x");
    expect(siteOfSpec(spec("instagram", "alice"))).toBe("instagram");
    expect(siteOfSpec(spec("url", "https://www.instagram.com/alice/"))).toBe("instagram");
    expect(siteOfSpec(spec("url", "https://x.com/alice/status/1234567890123456789"))).toBe("x");
    expect(siteOfSpec(spec("url", "https://example.com/gallery"))).toBe("url");
  });
});

describe("archiveEntrySite and sidecarCategorySite", () => {
  it("maps gallery-dl archive entry prefixes to grabberX site ids", () => {
    expect(archiveEntrySite("twitter1800000000000000001_1")).toBe("x");
    expect(archiveEntrySite("instagram3400000000000000001")).toBe("instagram");
    expect(archiveEntrySite("bluesky3kabc123_1")).toBe("bluesky");
    expect(archiveEntrySite("pixiv12345678_0")).toBe("pixiv");
    expect(archiveEntrySite("redditabc123_1")).toBe("reddit");
    expect(archiveEntrySite("tiktok7300000000000000001_1")).toBe("url");
    expect(archiveEntrySite("fapellophoto_user_12345")).toBe("url");
    expect(archiveEntrySite("unknown_1")).toBeNull();
  });

  it("maps sidecar category names to site ids", () => {
    expect(sidecarCategorySite("twitter")).toBe("x");
    expect(sidecarCategorySite("Instagram")).toBe("instagram");
    expect(sidecarCategorySite("bluesky")).toBe("bluesky");
    expect(sidecarCategorySite("tiktok")).toBe("url");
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

  it("truncates long base names so the suffix fits within 64 characters", () => {
    const longBase = "a".repeat(64);
    const result = disambiguatedFolderName(longBase, "instagram", new Set([longBase]));
    expect(result.length).toBeLessThanOrEqual(64);
    expect(result.endsWith("_instagram")).toBe(true);
  });
});

describe("classifyFileSite", () => {
  const candidates = ["x", "instagram"] as const;

  it("uses sidecar category first when present", () => {
    expect(classifyFileSite("ambiguous.jpg", candidates, EMPTY_IDS, "instagram")).toBe("instagram");
  });

  it("matches exact archive IDs cleanly between X and Instagram", () => {
    const archiveIds = extractArchiveSiteIds([
      "twitter1800000000000000001_1",
      "instagram3400000000000000001",
      "instagram3400000000000000002_3400000000000000003",
    ]);

    expect(classifyFileSite("1800000000000000001_1.jpg", candidates, archiveIds)).toBe("x");
    expect(classifyFileSite("3400000000000000001.mp4", candidates, archiveIds)).toBe("instagram");
    expect(classifyFileSite("3400000000000000002_3400000000000000003.jpg", candidates, archiveIds)).toBe("instagram");
  });

  it("distinguishes X media index from Instagram carousel IDs even without archive entries", () => {
    expect(classifyFileSite("1800000000000000001_1.jpg", candidates, EMPTY_IDS)).toBe("x");
    expect(classifyFileSite("3400000000000000001.jpg", candidates, EMPTY_IDS)).toBe("instagram");
    expect(classifyFileSite("3400000000000000002_3400000000000000003.jpg", candidates, EMPTY_IDS)).toBe("instagram");
  });

  it("recognizes Pixiv, Bluesky, Reddit, and TikTok filenames when in candidate set", () => {
    expect(classifyFileSite("12345678_p0.png", ["x", "pixiv"], EMPTY_IDS)).toBe("pixiv");
    expect(classifyFileSite("2025-05-01T12-00-00_3kabcdef23456_1.jpg", ["x", "bluesky"], EMPTY_IDS)).toBe("bluesky");
    expect(classifyFileSite("reddit_abc123_1.jpg", ["x", "reddit"], EMPTY_IDS)).toBe("reddit");
    const ttIds = extractArchiveSiteIds(["tiktok7312345678901234567_1"]);
    expect(classifyFileSite("7312345678901234567.mp4", ["x", "url"], ttIds)).toBe("url");
  });

  it("returns null for ambiguous or unrecognized filenames", () => {
    expect(classifyFileSite("random_photo.jpg", candidates, EMPTY_IDS)).toBeNull();
    // Single 19-digit ID without archive match is ambiguous between Instagram and TikTok (url).
    expect(classifyFileSite("7312345678901234567.mp4", ["instagram", "url"], EMPTY_IDS)).toBeNull();
  });
});

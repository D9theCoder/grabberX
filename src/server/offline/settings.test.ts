import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  compareOfflineNewestFirst,
  DEFAULT_OFFLINE_SETTINGS,
  estimateOfflineBytes,
  isAccountIncluded,
  isKindIncluded,
  OFFLINE_QUALITIES,
  OFFLINE_QUALITY_SPECS,
  offlineFileId,
  offlineFileUrl,
  offlinePresetId,
  offlineSettingsPatchSchema,
  offlineSettingsSchema,
  offlineThumbUrl,
} from "@/lib/offline";
import { moveOfflineCopies, offlineFilesCacheDir } from "@/server/offline/cache";
import { getOfflineSettings, resolveOfflineCacheDir, saveOfflineCacheDir, saveOfflineSettings } from "@/server/offline/settings";

let sandbox = "";

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "gather-offline-settings-"));
});

beforeEach(async () => {
  process.env.GATHER_HOME = await mkdtemp(join(sandbox, "home-"));
});

afterAll(async () => {
  delete process.env.GATHER_HOME;
  if (sandbox) await rm(sandbox, { recursive: true, force: true });
});

describe("offline settings schema", () => {
  it("is off by default and starts at the highest quality", () => {
    const parsed = offlineSettingsSchema.parse({});
    expect(parsed).toEqual(DEFAULT_OFFLINE_SETTINGS);
    expect(parsed).toMatchObject({ enabled: false, quality: "high", accounts: "all", phoneBudgetMB: 2000, onlyWhenPluggedIn: true });
  });

  it("rejects values outside the limits", () => {
    expect(offlineSettingsPatchSchema.safeParse({ phoneBudgetMB: 100 }).success).toBe(false);
    expect(offlineSettingsPatchSchema.safeParse({ phoneBudgetMB: 60000 }).success).toBe(false);
    expect(offlineSettingsPatchSchema.safeParse({ newestCount: 0 }).success).toBe(false);
    expect(offlineSettingsPatchSchema.safeParse({ quality: "ultra" }).success).toBe(false);
  });

  it("refuses keys that are not settings, such as the removed per-media options", () => {
    expect(offlineSettingsPatchSchema.safeParse({ image: { enabled: true } }).success).toBe(false);
    expect(offlineSettingsPatchSchema.safeParse({ prepareInBackground: true }).success).toBe(false);
  });

  it("names every quality level, each one stricter about size than the one before", () => {
    const edges = OFFLINE_QUALITIES.map((quality) => OFFLINE_QUALITY_SPECS[quality].imageMaxEdge);
    expect(edges).toEqual([...edges].sort((a, b) => b - a));
    for (const quality of OFFLINE_QUALITIES) {
      const spec = OFFLINE_QUALITY_SPECS[quality];
      expect(spec.ssimFloor).toBeGreaterThan(0.9);
      expect(spec.crf).toBeGreaterThan(18);
    }
  });
});

describe("offline settings storage", () => {
  it("returns the defaults when nothing is saved", async () => {
    expect(await getOfflineSettings()).toEqual(DEFAULT_OFFLINE_SETTINGS);
  });

  it("saves a patch on top of what is stored and keeps the rest", async () => {
    await saveOfflineSettings({ enabled: true, quality: "balanced" });
    const next = await saveOfflineSettings({ phoneBudgetMB: 4000 });
    expect(next).toMatchObject({ enabled: true, quality: "balanced", phoneBudgetMB: 4000 });
    expect(await getOfflineSettings()).toEqual(next);
  });

  it("drops duplicate and invalid account folder names", async () => {
    const saved = await saveOfflineSettings({ accounts: ["Alice", "alice", "..", "bob", "con"] });
    expect(saved.accounts).toEqual(["Alice", "bob"]);
  });

  it("reads a file written by the first version: valid values stay, old keys are ignored", async () => {
    await writeFile(
      join(process.env.GATHER_HOME!, "offline.json"),
      JSON.stringify({
        version: 1,
        enabled: true,
        accounts: ["alice"],
        includeVideos: false,
        selection: "newest",
        newestCount: 50,
        image: { enabled: true, maxEdge: 1280, maxKB: 300, format: "jpeg", quality: 60 },
        video: { enabled: true, maxHeight: 480, bitrateKbps: 800 },
        prepareInBackground: true,
        phoneBudgetMB: 1500,
      }),
    );
    const settings = await getOfflineSettings();
    expect(settings).toMatchObject({
      version: 2,
      enabled: true,
      accounts: ["alice"],
      includeVideos: false,
      selection: "newest",
      newestCount: 50,
      phoneBudgetMB: 1500,
      quality: "high",
    });
    expect(settings).not.toHaveProperty("image");
    expect(settings).not.toHaveProperty("prepareInBackground");
  });

  it("keeps the valid values when one is out of range, instead of resetting everything", async () => {
    await writeFile(
      join(process.env.GATHER_HOME!, "offline.json"),
      JSON.stringify({ enabled: true, quality: "compact", phoneBudgetMB: 5, newestCount: 120 }),
    );
    expect(await getOfflineSettings()).toMatchObject({ enabled: true, quality: "compact", newestCount: 120, phoneBudgetMB: 2000 });
  });

  it("falls back to defaults for a file that is not JSON, and writes valid JSON on save", async () => {
    await writeFile(join(process.env.GATHER_HOME!, "offline.json"), "{not json");
    expect(await getOfflineSettings()).toEqual(DEFAULT_OFFLINE_SETTINGS);
    await saveOfflineSettings({ enabled: true });
    expect(JSON.parse(await readFile(join(process.env.GATHER_HOME!, "offline.json"), "utf8"))).toMatchObject({ version: 2, enabled: true });
  });

  it("rejects an invalid patch with a readable message", async () => {
    await expect(saveOfflineSettings({ phoneBudgetMB: 1 })).rejects.toThrow("Use at least 500 MB.");
  });
});

describe("offline helpers", () => {
  it("matches accounts case-insensitively and kinds by their toggle", () => {
    expect(isAccountIncluded({ accounts: "all" }, "x")).toBe(true);
    expect(isAccountIncluded({ accounts: ["Alice"] }, "alice")).toBe(true);
    expect(isAccountIncluded({ accounts: ["Alice"] }, "bob")).toBe(false);
    expect(isKindIncluded({ includeImages: true, includeVideos: false }, "image")).toBe(true);
    expect(isKindIncluded({ includeImages: true, includeVideos: false }, "video")).toBe(false);
  });

  it("builds ids, preset ids and the URLs the service worker also builds", () => {
    expect(offlineFileId("a", "Image/2025", "1.png")).toBe("a/Image/2025/1.png");
    expect(offlineFileId("a", "", "1.png")).toBe("a/1.png");
    expect(offlinePresetId("image", "high")).toBe("img-v2-high");
    expect(offlinePresetId("video", "compact")).toBe("vid-v2-compact");
    expect(offlineThumbUrl("a", "Image", "1 2.png", "ff-1")).toBe("/m/api/offline/thumb?account=a&path=Image%2F1+2.png&v=ff-1");
    expect(offlineFileUrl("a", "", "1.png", "ff-1")).toBe("/m/api/offline/file?account=a&path=1.png&v=ff-1");
  });

  it("orders files newest first by the post id in the name", () => {
    const files = [
      { id: "a/9.png", filename: "9.png", mtime: 1 },
      { id: "a/100.png", filename: "100.png", mtime: 1 },
      { id: "a/20.png", filename: "20.png", mtime: 1 },
    ];
    expect([...files].sort(compareOfflineNewestFirst).map((file) => file.filename)).toEqual(["100.png", "20.png", "9.png"]);
  });

  describe("estimateOfflineBytes", () => {
    it("keeps small pictures as they are and shrinks big ones", () => {
      expect(estimateOfflineBytes({ kind: "image", size: 30_000 }, "high")).toBe(30_000);
      const big = estimateOfflineBytes({ kind: "image", size: 8_000_000, width: 6000, height: 4000 }, "high");
      expect(big).toBeLessThan(8_000_000 * 0.45);
      expect(big).toBeGreaterThan(0);
      const compact = estimateOfflineBytes({ kind: "image", size: 8_000_000, width: 6000, height: 4000 }, "compact");
      expect(compact).toBeLessThan(big);
    });

    it("counts a small video at its full size, because it is kept as it is", () => {
      const size = 3_000_000;
      expect(estimateOfflineBytes({ kind: "video", size, width: 720, height: 1280, duration: 20 }, "high")).toBe(size);
    });

    it("estimates a heavy video well under its size and never above it", () => {
      const size = 200_000_000;
      const estimate = estimateOfflineBytes({ kind: "video", size, width: 3840, height: 2160, duration: 80 }, "high");
      expect(estimate).toBeLessThan(size * 0.4);
      expect(estimate).toBeGreaterThan(0);
      expect(estimateOfflineBytes({ kind: "video", size: 1000, width: 3840, height: 2160, duration: 80 }, "high")).toBeLessThanOrEqual(1000);
    });

    it("halves a video of unknown length rather than guessing a bitrate", () => {
      expect(estimateOfflineBytes({ kind: "video", size: 10_000 }, "high")).toBe(5_000);
    });
  });
});

describe("offline cache folder", () => {
  it("keeps the default folder when none is chosen and refuses a relative path", async () => {
    expect(await resolveOfflineCacheDir("  ")).toBe("");
    await expect(resolveOfflineCacheDir("offline")).rejects.toThrow("full path");
  });

  it("accepts a writable folder, saves it, and moves the copies there", async () => {
    const target = join(sandbox, "elsewhere");
    expect(await resolveOfflineCacheDir(target)).toBe(target);
    const from = join(sandbox, "old");
    await mkdir(from, { recursive: true });
    await writeFile(join(from, "a.mp4"), "x");
    await writeFile(join(from, "b.avif.tmp"), "y");
    expect(await moveOfflineCopies(from, target)).toBe(1);
    expect(await readdir(target)).toEqual(["a.mp4"]);
    const saved = await saveOfflineCacheDir(target);
    expect(saved.cacheDir).toBe(target);
    expect(offlineFilesCacheDir()).toBe(target);
    expect((await getOfflineSettings()).cacheDir).toBe(target);
    await saveOfflineCacheDir("");
    expect(offlineFilesCacheDir()).toBe(join(process.env.GATHER_HOME!, "offline-files"));
  });

  it("does not let a patch change the folder", () => {
    expect(offlineSettingsPatchSchema.safeParse({ cacheDir: "C:/x" }).success).toBe(false);
  });
});

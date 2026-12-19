import { describe, expect, it } from "vitest";
import {
  copyRefusal,
  DEFAULT_OFFLINE_SETTINGS,
  effectiveAccountRule,
  estimateOfflineBytes,
  isAccountIncluded,
  isKindListed,
  OFFLINE_PRESETS,
  offlineProfileText,
  offlineSettingsPatchSchema,
  offlineSettingsSchema,
  parseOfflineProfile,
  phoneOfflineSettingsSchema,
  planTierOf,
  selectAccountFiles,
} from "./offline";
import type { OfflineIndexFile, OfflineSettings } from "./offline";

const settings = (change: Partial<OfflineSettings> = {}): OfflineSettings => ({ ...DEFAULT_OFFLINE_SETTINGS, ...change });

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 19);

function file(name: string, change: Partial<OfflineIndexFile> = {}): OfflineIndexFile {
  return { id: `a/${name}`, account: "a", folder: "", filename: name, kind: "image", size: 1000, mtime: NOW, v: "1", ...change };
}

describe("offline settings", () => {
  it("reads a version 2 file with today's behaviour for everything new", () => {
    // The PC reads a file field by field (`validFields`), so an old version number falls away like any bad field.
    const parsed = offlineSettingsSchema.parse({ enabled: true, quality: "balanced" });
    expect(parsed).toMatchObject({
      version: 3,
      enabled: true,
      quality: "balanced",
      selection: "all",
      favorites: "normal",
      order: "newest",
      maxFileMB: 0,
      maxVideoMinutes: 0,
      imageWorkers: 0,
      videoWorkers: 1,
      waitForDownloads: true,
      accountRules: {},
    });
  });

  it("takes a patch for one account's rule, or its removal", () => {
    expect(offlineSettingsPatchSchema.safeParse({ accountRule: { folder: "alice", rule: { mode: "thumbs" } } }).success).toBe(true);
    expect(offlineSettingsPatchSchema.safeParse({ accountRule: { folder: "alice", rule: null } }).success).toBe(true);
    expect(offlineSettingsPatchSchema.safeParse({ accountRule: { folder: "alice", rule: { mode: "all" } } }).success).toBe(false);
  });

  it("lets an older phone-facing answer through, and an unknown quality fall back", () => {
    const old = phoneOfflineSettingsSchema.parse({ enabled: true, quality: "high", phoneBudgetMB: 2000, pcCacheMB: 10000, onlyWhenPluggedIn: true });
    expect(old.accountRules).toBeUndefined();
    expect(phoneOfflineSettingsSchema.parse({ ...old, quality: "lossless" }).quality).toBe("high");
  });
});

describe("account rules", () => {
  it("lists an account its rule brings in, even when it isn't among the chosen ones", () => {
    const chosen = settings({ accounts: ["bob"], accountRules: { Alice: { mode: "copies" }, bob: { mode: "hidden" } } });
    expect(isAccountIncluded(chosen, "alice")).toBe(true);
    expect(isAccountIncluded(chosen, "bob")).toBe(false);
    expect(isAccountIncluded(chosen, "carol")).toBe(false);
  });

  it("fills what a rule leaves out from the settings for every account", () => {
    const rules = settings({ quality: "balanced", accountRules: { a: { mode: "inherit", media: "videos", budgetMB: 100, priority: "high" } } });
    expect(effectiveAccountRule(rules, "A")).toMatchObject({
      listed: true,
      copies: true,
      includeImages: false,
      includeVideos: true,
      quality: "balanced",
      budgetBytes: 100 * 1024 * 1024,
      priority: "high",
    });
    expect(isKindListed(rules, "a", "image")).toBe(false);
    expect(effectiveAccountRule(settings({ accountRules: { a: { mode: "thumbs" } } }), "a")).toMatchObject({ listed: true, copies: false });
  });

  it("picks the newest files, or those of the last days by their post date", () => {
    const files = [file("100_1.jpg"), file("300_1.jpg"), file("200_1.jpg", { kind: "video" })];
    const newest = effectiveAccountRule(settings({ selection: "newest", newestCount: 2 }), "a");
    expect(selectAccountFiles(files, newest, () => NOW, NOW).map((item) => item.filename)).toEqual(["300_1.jpg", "200_1.jpg"]);

    const days = effectiveAccountRule(settings({ selection: "days", newestDays: 7, includeVideos: false }), "a");
    const dates: Record<string, number> = { "100_1.jpg": NOW - 30 * DAY, "300_1.jpg": NOW - DAY };
    expect(selectAccountFiles(files, days, (item) => dates[item.filename] ?? 0, NOW).map((item) => item.filename)).toEqual(["300_1.jpg"]);
  });

  it("refuses a copy for the limits and the favorites rule, and ranks favorites first when asked", () => {
    const limits = settings({ maxFileMB: 1, maxVideoMinutes: 2, favorites: "only" });
    const rule = effectiveAccountRule(limits, "a");
    expect(copyRefusal(limits, rule, { kind: "image", size: 100 }, false)).toBe("favorites");
    expect(copyRefusal(limits, rule, { kind: "image", size: 2 * 1024 * 1024 }, true)).toBe("size");
    expect(copyRefusal(limits, rule, { kind: "video", size: 100, duration: 200 }, true)).toBe("length");
    expect(copyRefusal(limits, rule, { kind: "video", size: 100, duration: 100 }, true)).toBeNull();
    expect(copyRefusal(limits, { copies: false }, { kind: "image", size: 1 }, true)).toBe("account");

    const first = settings({ favorites: "first" });
    expect(planTierOf(first, { priority: "low" }, true)).toBe(0);
    expect(planTierOf(first, { priority: "high" }, false)).toBe(1);
    expect(planTierOf(settings(), { priority: "normal" }, true)).toBe(2);
  });

  it("counts an original as its own size", () => {
    expect(estimateOfflineBytes({ kind: "video", size: 5_000_000, duration: 10 }, "original")).toBe(5_000_000);
  });
});

describe("offline profiles", () => {
  it("round-trips what to save, without turning sync on or naming a folder", () => {
    const saved = settings({ enabled: true, cacheDir: "D:\\copies", quality: "compact", accountRules: { a: { mode: "thumbs" } } });
    const parsed = parseOfflineProfile(offlineProfileText(saved));
    expect("patch" in parsed && parsed.patch).toMatchObject({ quality: "compact", accountRules: { a: { mode: "thumbs" } } });
    expect("patch" in parsed && ("enabled" in parsed.patch || "cacheDir" in parsed.patch)).toBe(false);
  });

  it("keeps the good settings of a profile and counts the rest", () => {
    const text = JSON.stringify({ kind: "grabberX offline profile", version: 1, settings: { quality: "high", order: "sideways" } });
    expect(parseOfflineProfile(text)).toEqual({ patch: { quality: "high" }, ignored: 1 });
    expect(parseOfflineProfile("{}")).toEqual({ error: "That isn't a grabberX offline profile." });
  });

  it("has presets the settings accept", () => {
    for (const preset of OFFLINE_PRESETS) expect(offlineSettingsPatchSchema.safeParse(preset.patch).success, preset.id).toBe(true);
  });
});

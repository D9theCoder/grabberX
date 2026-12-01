import { describe, expect, it } from "vitest";
import {
  changedAdvancedKeys,
  datePresetRange,
  toIsoDate,
} from "@/lib/form-helpers";
import { DEFAULT_ADVANCED } from "@/lib/spec";

describe("datePresetRange", () => {
  const today = new Date(2026, 10, 11);

  it("returns nothing for all time and custom", () => {
    expect(datePresetRange("all", today)).toEqual({});
    expect(datePresetRange("custom", today)).toEqual({});
  });

  it("starts 30 days back", () => {
    expect(datePresetRange("30d", today)).toEqual({ dateFrom: "2026-10-12" });
  });

  it("starts on 1 January for this year", () => {
    expect(datePresetRange("year", today)).toEqual({ dateFrom: "2026-01-01" });
  });
});

describe("toIsoDate", () => {
  it("zero-pads month and day in local time", () => {
    expect(toIsoDate(new Date(2026, 0, 5))).toBe("2026-01-05");
  });
});

describe("changedAdvancedKeys", () => {
  const cookies = { browser: "firefox" as const };

  it("is empty for the defaults", () => {
    expect(changedAdvancedKeys({ ...DEFAULT_ADVANCED, cookies }, cookies)).toEqual([]);
  });

  it("lists each changed key once", () => {
    const changed = { ...DEFAULT_ADVANCED, cookies, sleepRequest: 2, retweets: true, imageSize: "large" as const };
    expect(changedAdvancedKeys(changed, cookies).sort()).toEqual(["imageSize", "retweets", "sleepRequest"]);
  });

  it("treats a different cookie browser as changed", () => {
    expect(changedAdvancedKeys({ ...DEFAULT_ADVANCED, cookies: { browser: "chrome" } }, cookies)).toEqual(["cookies"]);
  });
});

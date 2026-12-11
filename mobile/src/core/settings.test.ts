import { describe, expect, it } from "vitest";
import { phoneActionSchema } from "@/lib/mobile-actions";
import type { PcSettings } from "./api";
import { applyChange, changeAction, cookiesPatch, frequencyOfKind, wholeNumber } from "./settings";

const current: PcSettings = {
  settings: {
    cookies: { browser: "firefox" },
    defaultMedia: "all",
    historyRetention: 200,
    concurrency: 1,
    schedule: { enabled: false, frequency: { kind: "daily", time: "03:00" } },
  },
  offline: { enabled: false, quality: "high", phoneBudgetMB: 2000, pcCacheMB: 10000, onlyWhenPluggedIn: true },
};

describe("changing settings", () => {
  it("sends actions the PC accepts", () => {
    for (const change of [
      { settings: { concurrency: 2 } },
      { settings: cookiesPatch("chrome", " work ") },
      { settings: { schedule: { enabled: true, frequency: frequencyOfKind("everyHours") } } },
      { offline: { enabled: true, quality: "compact" as const } },
    ]) {
      expect(phoneActionSchema.safeParse(changeAction(change)).success).toBe(true);
    }
  });

  it("shows the change before the PC answers", () => {
    expect(applyChange(current, { offline: { enabled: true } }).offline).toEqual({ ...current.offline, enabled: true });
    expect(applyChange(current, { settings: { concurrency: 3 } }).settings.concurrency).toBe(3);
  });

  it("leaves out an empty browser profile", () => {
    expect(cookiesPatch("edge", "  ")).toEqual({ cookies: { browser: "edge" } });
  });

  it("takes whole numbers only", () => {
    expect(wholeNumber(" 24 ")).toBe(24);
    for (const raw of ["", "1.5", "-1", "two"]) expect(wholeNumber(raw)).toBeNull();
  });
});

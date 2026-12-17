import { describe, expect, it } from "vitest";
import { createDefaultSpec, DEFAULT_ADVANCED } from "./spec";
import type { JobSpec } from "./spec";
import { applyUpdateLimit, describeUpdateLimit, updateLimitSchema } from "./update-limits";

const update: JobSpec = {
  ...createDefaultSpec({ defaultMedia: "all", cookies: DEFAULT_ADVANCED.cookies }),
  account: "alice",
  advanced: { ...DEFAULT_ADVANCED, abortAfterSkipped: 20, sincePostId: "1800000000000000000" },
};

describe("applyUpdateLimit", () => {
  it("keeps the stop at posts already here for the newest files, and caps how many", () => {
    const spec = applyUpdateLimit(update, { kind: "newest", files: 10 });
    expect(spec.advanced).toMatchObject({ range: 10, abortAfterSkipped: 20, sincePostId: "1800000000000000000" });
    expect(spec.dateFrom).toBeUndefined();
  });

  it("drops that stop for a date window, which may lie before the newest post here", () => {
    const spec = applyUpdateLimit(update, { kind: "between", to: "2024-12-31" });
    expect(spec.dateTo).toBe("2024-12-31");
    expect(spec.dateFrom).toBeUndefined();
    expect(spec.advanced.abortAfterSkipped).toBeUndefined();
    expect(spec.advanced.sincePostId).toBeUndefined();
    expect(spec.advanced.range).toBeUndefined();
    expect(applyUpdateLimit(update, { kind: "since", from: "2026-12-01" }).dateFrom).toBe("2026-12-01");
  });

  it("leaves the update it was given alone", () => {
    applyUpdateLimit(update, { kind: "since", from: "2026-12-01" });
    expect(update.advanced.sincePostId).toBe("1800000000000000000");
  });
});

describe("updateLimitSchema", () => {
  it("wants a real date and a window that runs forward", () => {
    expect(updateLimitSchema.safeParse({ kind: "since", from: "2026-02-30" }).success).toBe(false);
    expect(updateLimitSchema.safeParse({ kind: "between" }).success).toBe(false);
    expect(updateLimitSchema.safeParse({ kind: "between", from: "2026-02-01", to: "2026-01-01" }).success).toBe(false);
    expect(updateLimitSchema.safeParse({ kind: "newest", files: 0 }).success).toBe(false);
    expect(updateLimitSchema.safeParse({ kind: "newest", files: 5 }).success).toBe(true);
  });
});

it("says what the limit gets in plain words", () => {
  expect(describeUpdateLimit({ kind: "newest", files: 1 })).toBe("the newest file");
  expect(describeUpdateLimit({ kind: "between", from: "2026-01-01", to: "2026-06-30" })).toBe("posts from 2026-01-01 to 2026-06-30");
  expect(describeUpdateLimit({ kind: "between", to: "2025-12-31" })).toBe("posts up to 2025-12-31");
});

import { describe, expect, it } from "vitest";
import { checkSummary, updateCheckStateSchema, updatesOverview } from "./update-check";

describe("updateCheckStateSchema", () => {
  it("reads a finished check, dropping a result of a kind it doesn't know", () => {
    const parsed = updateCheckStateSchema.parse({
      status: "done",
      total: 3,
      checked: 3,
      cancelled: false,
      results: [
        { folder: "alice", state: "stale", newFiles: 4, more: false },
        { folder: "bob", state: "current" },
        { folder: "carol", state: "someday", why: "newer PC" },
      ],
    });
    expect(parsed.status === "done" && parsed.results.map((result) => result.folder)).toEqual(["alice", "bob"]);
    expect(checkSummary(parsed)).toBe("1 account has new files.");
  });

  it("refuses what isn't a check", () => {
    expect(updateCheckStateSchema.safeParse({ status: "busy" }).success).toBe(false);
  });
});

describe("updatesOverview", () => {
  it("leaves out accounts that are updating and puts paused ones apart", () => {
    const state = {
      status: "done" as const,
      total: 4,
      checked: 4,
      cancelled: false,
      results: [
        { folder: "Alice", state: "stale" as const, newFiles: 4, more: false },
        { folder: "bob", state: "stale" as const, newFiles: 1, more: false },
        { folder: "carol", state: "stale" as const, newFiles: 9, more: true },
        { folder: "dan", state: "unknown" as const, reason: "Signed out" },
      ],
    };
    const overview = updatesOverview(state, ["alice"], ["Carol"]);
    expect(overview.waiting.map((result) => result.folder)).toEqual(["bob"]);
    expect(overview.pausedWithNew.map((result) => result.folder)).toEqual(["carol"]);
    expect(overview.unknown.map((result) => result.folder)).toEqual(["dan"]);
  });
});

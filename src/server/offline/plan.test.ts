import { describe, expect, it } from "vitest";
import type { OfflineIndexFile, OfflinePlanEntry } from "@/lib/offline";
import { buildOfflinePlan, comparePlanOrder, pathInAccount, PlanTracker, planTotals } from "@/server/offline/plan";
import type { CopyOutcome } from "@/server/offline/plan";

function file(name: string, over: Partial<OfflineIndexFile> = {}): OfflineIndexFile {
  return {
    id: `a/Image/${name}`,
    account: "a",
    folder: "Image",
    filename: name,
    kind: "image",
    size: 1_000_000,
    mtime: 1,
    v: `${name}-v`,
    ...over,
  };
}

const MB = 1024 * 1024;

describe("comparePlanOrder", () => {
  it("puts the newest post first by the number in the file name", () => {
    const names = ["9_1.jpg", "100_1.jpg", "20_1.jpg", "20_2.jpg"];
    const sorted = names.map((name) => file(name)).sort(comparePlanOrder);
    expect(sorted.map((entry) => entry.filename)).toEqual(["100_1.jpg", "20_2.jpg", "20_1.jpg", "9_1.jpg"]);
  });

  it("is stable for the same name in two folders", () => {
    const a = file("5_1.jpg", { id: "a/Image/5_1.jpg" });
    const b = file("5_1.jpg", { id: "a/Video/5_1.jpg", folder: "Video" });
    expect([b, a].sort(comparePlanOrder).map((entry) => entry.id)).toEqual(["a/Image/5_1.jpg", "a/Video/5_1.jpg"]);
  });
});

describe("pathInAccount", () => {
  it("joins the folder and the name, and tolerates a flat account", () => {
    expect(pathInAccount({ folder: "Image/2025", filename: "1.png" })).toBe("Image/2025/1.png");
    expect(pathInAccount({ folder: "", filename: "1.png" })).toBe("1.png");
  });
});

describe("buildOfflinePlan", () => {
  const pending: CopyOutcome = { state: "pending" };

  it("lists files newest first with their state", () => {
    const files = [file("1_1.jpg"), file("3_1.jpg"), file("2_1.jpg")];
    const plan = buildOfflinePlan({
      files,
      quality: "high",
      budgetBytes: 100 * MB,
      copyOf: (f) => (f.filename === "3_1.jpg" ? { state: "ready", bytes: 400_000 } : pending),
    });
    expect(plan.map((entry) => [entry.path, entry.state])).toEqual([
      ["Image/3_1.jpg", "ready"],
      ["Image/2_1.jpg", "pending"],
      ["Image/1_1.jpg", "pending"],
    ]);
    expect(plan[0]).toMatchObject({ id: "a/Image/3_1.jpg", account: "a", v: "3_1.jpg-v", kind: "image", bytes: 400_000 });
  });

  it("counts the real size of a finished copy and the estimate of the rest against the budget", () => {
    const files = Array.from({ length: 10 }, (_, i) => file(`${i + 1}_1.jpg`, { size: 4 * MB, width: 6000, height: 4000 }));
    const plan = buildOfflinePlan({
      files,
      quality: "high",
      budgetBytes: 3 * MB,
      copyOf: () => ({ state: "ready", bytes: MB }),
    });
    expect(plan).toHaveLength(3);
    expect(planTotals(plan).readyBytes).toBe(3 * MB);
  });

  it("skips a file too big for what is left, so one huge video cannot empty the plan", () => {
    const files = [file("3_1.jpg", { size: 10 * MB }), file("2_1.jpg", { size: 100_000 }), file("1_1.jpg", { size: 100_000 })];
    const plan = buildOfflinePlan({
      files,
      quality: "high",
      budgetBytes: 2 * MB,
      copyOf: (f) => ({ state: "ready", bytes: f.size }),
    });
    expect(plan.map((entry) => entry.path)).toEqual(["Image/2_1.jpg", "Image/1_1.jpg"]);
  });

  it("lists a file that cannot be converted but gives it no room", () => {
    const files = [file("3_1.jpg"), file("2_1.jpg"), file("1_1.jpg")];
    const plan = buildOfflinePlan({
      files,
      quality: "high",
      budgetBytes: 2 * MB,
      copyOf: (f) => (f.filename === "3_1.jpg" ? { state: "failed" } : { state: "ready", bytes: MB }),
    });
    expect(plan.map((entry) => [entry.path, entry.state, entry.bytes])).toEqual([
      ["Image/3_1.jpg", "failed", 0],
      ["Image/2_1.jpg", "ready", MB],
      ["Image/1_1.jpg", "ready", MB],
    ]);
  });

  it("uses a presorted list as it is", () => {
    const files = [file("1_1.jpg"), file("2_1.jpg")];
    const plan = buildOfflinePlan({ files, sorted: true, quality: "high", budgetBytes: 100 * MB, copyOf: () => pending });
    expect(plan.map((entry) => entry.path)).toEqual(["Image/1_1.jpg", "Image/2_1.jpg"]);
  });
});

describe("planTotals", () => {
  it("adds up each state", () => {
    const entries: OfflinePlanEntry[] = [
      { id: "1", account: "a", path: "1", v: "v", kind: "image", bytes: 10, state: "ready" },
      { id: "2", account: "a", path: "2", v: "v", kind: "image", bytes: 20, state: "pending" },
      { id: "3", account: "a", path: "3", v: "v", kind: "video", bytes: 0, state: "failed" },
    ];
    expect(planTotals(entries)).toEqual({ planned: 3, ready: 1, pending: 1, failed: 1, readyBytes: 10, pendingBytes: 20 });
  });
});

describe("PlanTracker", () => {
  const entry = (id: string, state: OfflinePlanEntry["state"] = "pending", bytes = 10): OfflinePlanEntry => ({
    id,
    account: "a",
    path: id,
    v: "v",
    kind: "image",
    bytes,
    state,
  });

  it("reports whether the plan changed", () => {
    const tracker = new PlanTracker();
    expect(tracker.update([entry("1")])).toBe(true);
    expect(tracker.seq).toBe(1);
    expect(tracker.update([entry("1")])).toBe(false);
    expect(tracker.seq).toBe(1);
    expect(tracker.update([entry("1", "ready", 8)])).toBe(true);
    expect(tracker.seq).toBe(2);
  });

  it("answers an unknown epoch or position with the whole plan", () => {
    const tracker = new PlanTracker();
    tracker.update([entry("1"), entry("2")]);
    expect(tracker.since(null, null)).toMatchObject({ full: true, removed: [] });
    expect(tracker.since(0, "another-epoch").full).toBe(true);
    expect(tracker.since(0, "another-epoch").entries).toHaveLength(2);
  });

  it("answers a known position with only what changed or left", () => {
    const tracker = new PlanTracker();
    tracker.update([entry("1"), entry("2"), entry("3")]);
    const seen = tracker.seq;
    tracker.update([entry("1", "ready"), entry("2"), entry("4")]);
    const delta = tracker.since(seen, tracker.epoch);
    expect(delta.full).toBe(false);
    expect(delta.entries.map((item) => item.id).sort()).toEqual(["1", "4"]);
    expect(delta.removed).toEqual(["3"]);
    expect(tracker.since(tracker.seq, tracker.epoch)).toEqual({ full: false, entries: [], removed: [] });
  });

  it("falls back to the whole plan when the removal log has forgotten what the phone missed", () => {
    const tracker = new PlanTracker();
    tracker.update(Array.from({ length: 5001 }, (_, i) => entry(String(i))));
    tracker.update([]);
    expect(tracker.since(1, tracker.epoch).full).toBe(true);
    expect(tracker.since(tracker.seq, tracker.epoch).full).toBe(false);
  });

  it("has a different epoch for every tracker, so a restart is noticed", () => {
    expect(new PlanTracker().epoch).not.toBe(new PlanTracker().epoch);
  });
});

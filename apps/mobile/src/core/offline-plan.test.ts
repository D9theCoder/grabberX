import { describe, expect, it } from "vitest";
import type { OfflinePlanEntry, OfflinePlanResponse } from "@grabberx/shared/lib/offline";
import { applyPlan, copyFileName, copyStatus, fileKey, nextDownloads, readCopies, staleNames } from "./offline-plan";
import type { Plan } from "./offline-plan";

const entry = (id: number, over: Partial<OfflinePlanEntry> = {}): OfflinePlanEntry => ({
  id: `a/Image/${id}_1.jpg`,
  account: "a",
  path: `Image/${id}_1.jpg`,
  v: "v1",
  kind: "image",
  bytes: 100,
  state: "ready",
  ...over,
});

const response = (over: Partial<OfflinePlanResponse> = {}): OfflinePlanResponse => ({
  ok: true,
  enabled: true,
  epoch: "e1",
  seq: 1,
  full: true,
  budgetBytes: 1000,
  entries: [],
  removed: [],
  totals: { planned: 0, ready: 0, pending: 0, failed: 0, readyBytes: 0, pendingBytes: 0 },
  paused: null,
  etaSeconds: null,
  ffmpeg: true,
  imagePreset: "img-v2-high",
  videoPreset: "vid-v2-high",
  ...over,
});

const plan = (...entries: OfflinePlanEntry[]): Plan => applyPlan(null, response({ entries }));
const ids = (entries: readonly OfflinePlanEntry[]) => entries.map((item) => item.id);
const held = (item: OfflinePlanEntry, preset = "img-v2-high") => copyFileName(fileKey(item), preset, item.bytes);

describe("applyPlan", () => {
  it("takes a full plan as it comes", () => {
    expect(ids(plan(entry(3), entry(2)).ordered)).toEqual(ids([entry(3), entry(2)]));
  });

  it("merges changes and removals, newest first", () => {
    const before = plan(entry(30), entry(20), entry(10));
    const after = applyPlan(
      before,
      response({ full: false, seq: 2, entries: [entry(100), entry(20, { bytes: 55 })], removed: [entry(10).id] }),
    );
    expect(ids(after.ordered)).toEqual(ids([entry(100), entry(30), entry(20)]));
    expect(after.entries.get(entry(20).id)?.bytes).toBe(55);
    expect(after.seq).toBe(2);
    expect(before.entries.size).toBe(3);
  });

  it("keeps the order a full sort would give through many changes", () => {
    let seed = 7;
    const next = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    let current = plan(...[900, 700, 500, 300, 100].map((id) => entry(id)));
    for (let seq = 2; seq < 300; seq++) {
      // New ones, ones that only changed state, and ones that left, sometimes all of the same file.
      const changes = Array.from({ length: next(4) }, () => entry(next(1000), { bytes: next(500), state: "pending" }));
      const removed = Array.from({ length: next(3) }, () => entry(next(1000)).id);
      current = applyPlan(current, response({ full: false, seq, entries: changes, removed }));
      const sorted = [...current.entries.values()].sort((a, b) => Number(b.id.match(/(\d+)_/)![1]) - Number(a.id.match(/(\d+)_/)![1]));
      expect(ids(current.ordered)).toEqual(ids(sorted));
      expect(current.ordered.every((item) => current.entries.get(item.id) === item)).toBe(true);
    }
    expect(current.entries.size).toBeGreaterThan(100);
  });

  it("replaces everything when the PC restarted and sends a full plan again", () => {
    const after = applyPlan(plan(entry(1), entry(2)), response({ epoch: "e2", entries: [entry(9)] }));
    expect(ids(after.ordered)).toEqual([entry(9).id]);
  });
});

describe("nextDownloads", () => {
  const none = () => false;

  it("takes ready copies it doesn't have, newest first", () => {
    const wanted = plan(entry(4), entry(3, { state: "pending" }), entry(2, { state: "failed" }), entry(1));
    expect(ids(nextDownloads(wanted, new Map(), none, 10))).toEqual(ids([entry(4), entry(1)]));
    const have = readCopies([held(entry(4))]);
    expect(ids(nextDownloads(wanted, have, none, 10))).toEqual(ids([entry(1)]));
  });

  it("fetches again at a new quality", () => {
    const have = readCopies([held(entry(4), "img-v2-compact")]);
    expect(nextDownloads(plan(entry(4)), have, none, 10)).toHaveLength(1);
  });

  it("stops at the phone's budget, counting what is already held", () => {
    const wanted = applyPlan(null, response({ budgetBytes: 250, entries: [entry(3), entry(2), entry(1)] }));
    expect(nextDownloads(wanted, new Map(), none, 10)).toHaveLength(2);
    expect(nextDownloads(wanted, readCopies([held(entry(3))]), none, 10)).toHaveLength(1);
  });

  it("leaves out what is being left alone, and respects the batch size", () => {
    const wanted = plan(entry(3), entry(2), entry(1));
    expect(ids(nextDownloads(wanted, new Map(), (item) => item.id === entry(3).id, 1))).toEqual([entry(2).id]);
  });
});

describe("staleNames", () => {
  it("drops copies that left the plan, changed, or were made at another quality, and their half-downloads", () => {
    const wanted = plan(entry(1), entry(2, { v: "v2" }), entry(3));
    const keep = [held(entry(1)), `${fileKey(entry(3))}.img-v2-high.part`];
    const drop = [
      held(entry(2)),
      held(entry(4)),
      held(entry(3), "img-v2-compact"),
      `${fileKey(entry(4))}.img-v2-high.part`,
    ];
    expect(staleNames(wanted, [...keep, ...drop])).toEqual(drop);
  });
});

describe("names on disk", () => {
  it("reads finished copies back and ignores half-downloaded ones", () => {
    const name = held(entry(1));
    expect(readCopies([name, `${fileKey(entry(2))}.img-v2-high.part`, ".nomedia"])).toEqual(
      new Map([[fileKey(entry(1)), { name, preset: "img-v2-high", bytes: 100 }]]),
    );
  });

  it("tells files and versions apart", () => {
    const keys = new Set(Array.from({ length: 30_000 }, (_, i) => fileKey({ id: `acct/Image/${1_700_000_000 + i}_1.jpg`, v: "a-b" })));
    expect(keys.size).toBe(30_000);
    expect(fileKey({ id: "a", v: "1" })).not.toBe(fileKey({ id: "a", v: "2" }));
  });
});

describe("copyStatus", () => {
  it.each([
    [200, "ready"],
    [206, "ready"],
    [202, "later"],
    [422, "never"],
    [501, "never"],
    [401, "revoked"],
    [403, "refused"],
    [404, "refused"],
    [500, "retry"],
    [416, "retry"],
  ] as const)("reads %i as %s", (status, meaning) => {
    expect(copyStatus(status)).toBe(meaning);
  });
});

describe("plans with tiers and an account's own quality", () => {
  it("puts a changed entry in the place its tier and the plan's order give it", () => {
    const first = applyPlan(null, response({ order: "oldest", entries: [entry(1), entry(2), entry(3)] }));
    const next = applyPlan(first, response({ seq: 2, full: false, order: "oldest", entries: [entry(3, { tier: 0 }), entry(4)] }));
    expect(ids(next.ordered)).toEqual(["a/Image/3_1.jpg", "a/Image/1_1.jpg", "a/Image/2_1.jpg", "a/Image/4_1.jpg"]);
  });

  it("fetches and keeps a copy at the account's own preset", () => {
    const own = entry(1, { preset: "img-v2-original" });
    const current = plan(own, entry(2));
    expect(ids(nextDownloads(current, readCopies([held(entry(2))]), () => false, 10))).toEqual([own.id]);
    expect(staleNames(current, [held(own, "img-v2-original"), held(own)])).toEqual([held(own)]);
  });
});

import { describe, expect, it } from "vitest";
import type { OfflinePlanEntry } from "@grabberx/shared/lib/offline";
import { buildOfflinePlan, comparePlanFiles, PlanTracker } from "@/server/offline/plan";
import type { CopyOutcome, PlanFile } from "@/server/offline/plan";

/** A small deterministic generator, so a failure can be replayed from its seed. */
function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) % below;
  };
}

const entry = (id: string, bytes: number, state: OfflinePlanEntry["state"]): OfflinePlanEntry =>
  ({ id, account: "a", path: id, v: "1", kind: "image", bytes, state });

/** What the phone does with an answer (`OfflineSyncEngine`): replace, or add the entries and then drop the removed. */
function apply(plan: Map<string, OfflinePlanEntry>, answer: ReturnType<PlanTracker["since"]>) {
  if (answer.full) return new Map(answer.entries.map((item) => [item.id, item]));
  for (const item of answer.entries) plan.set(item.id, item);
  for (const id of answer.removed) plan.delete(id);
  return plan;
}

const byId = (items: Iterable<OfflinePlanEntry>) => [...items].sort((a, b) => a.id.localeCompare(b.id));

describe("PlanTracker deltas", () => {
  it("leaves a phone with the PC's plan, however many changes it slept through", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const next = random(seed);
      const tracker = new PlanTracker();
      let phone = new Map<string, OfflinePlanEntry>();
      let seq: number | null = null;
      for (let step = 0; step < 40; step++) {
        const plan: OfflinePlanEntry[] = [];
        for (let id = 0; id < 8; id++) {
          if (next(3) > 0) plan.push(entry(String(id), 1 + next(2), next(2) ? "ready" : "pending"));
        }
        tracker.update(plan);
        if (next(3) !== 0) continue;
        phone = apply(phone, tracker.since(seq, tracker.epoch));
        seq = tracker.seq;
        expect(byId(phone.values()), `seed ${seed}, step ${step}`).toEqual(byId(tracker.current));
      }
    }
  });

  it("answers with the whole plan after a restart", () => {
    const tracker = new PlanTracker();
    tracker.update([entry("1", 1, "ready")]);
    expect(tracker.since(1, "an older process").full).toBe(true);
  });
});

describe("buildOfflinePlan", () => {
  const file = (account: string, name: string, size: number, tier = 2, extra: Partial<PlanFile> = {}): PlanFile => ({
    file: { id: `${account}/${name}`, account, folder: "", filename: name, kind: "image", size, mtime: 0, v: "1" },
    quality: "original",
    tier,
    accountBudget: null,
    refusal: null,
    ...extra,
  });
  const pending = (): CopyOutcome => ({ state: "pending" });

  it("puts lower tiers first, then follows the order asked for", () => {
    const files = [file("a", "100_1.jpg", 10), file("a", "300_1.jpg", 30), file("b", "200_1.jpg", 5, 0), file("a", "50_1.jpg", 1)];
    const ids = (order: "newest" | "oldest" | "smallest") => [...files].sort(comparePlanFiles(order)).map((item) => item.file.id);
    expect(ids("newest")).toEqual(["b/200_1.jpg", "a/300_1.jpg", "a/100_1.jpg", "a/50_1.jpg"]);
    expect(ids("oldest")).toEqual(["b/200_1.jpg", "a/50_1.jpg", "a/100_1.jpg", "a/300_1.jpg"]);
    expect(ids("smallest")).toEqual(["b/200_1.jpg", "a/50_1.jpg", "a/100_1.jpg", "a/300_1.jpg"]);
  });

  it("stops an account at its own limit and gives the room left to the others", () => {
    const capped = { accountBudget: 15 };
    const files = [file("a", "3.jpg", 10, 2, capped), file("a", "2.jpg", 10, 2, capped), file("b", "1.jpg", 10)];
    const { entries, skipped } = buildOfflinePlan({ files, budgetBytes: 100, copyOf: pending });
    expect(entries.map((entry) => entry.id)).toEqual(["a/3.jpg", "b/1.jpg"]);
    expect(skipped.budget).toBe(1);
  });

  it("counts what it leaves out, and marks an account's own quality and a tier on the entry", () => {
    const files = [
      file("a", "4.jpg", 1, 0, { preset: "img-v2-compact" }),
      file("a", "3.jpg", 1, 2, { refusal: "size" }),
      file("a", "2.jpg", 1, 2, { refusal: "account" }),
      file("a", "1.jpg", 1),
    ];
    const { entries, skipped } = buildOfflinePlan({ files, budgetBytes: 100, copyOf: pending });
    expect(entries).toEqual([
      expect.objectContaining({ id: "a/4.jpg", preset: "img-v2-compact", tier: 0, bytes: 1, state: "pending" }),
      expect.not.objectContaining({ tier: expect.anything() }),
    ]);
    expect(skipped).toEqual({ size: 1, length: 0, favorites: 0, account: 1, budget: 0 });
  });
});

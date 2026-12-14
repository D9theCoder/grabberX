import { describe, expect, it } from "vitest";
import type { OfflinePlanEntry } from "@grabberx/shared/lib/offline";
import { PlanTracker } from "@/server/offline/plan";

/** A small deterministic generator, so a failure can be replayed from its seed. */
function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) % below;
  };
}

const entry = (id: string, bytes: number, state: OfflinePlanEntry["state"]): OfflinePlanEntry => ({
  id,
  account: "a",
  path: id,
  v: "1",
  kind: "image",
  bytes,
  state,
});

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

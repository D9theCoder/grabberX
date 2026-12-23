import { describe, expect, it } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import type { Run, RunStatus } from "@grabberx/shared/lib/spec";
import { batchFraction, batchNotice } from "@/lib/queue-notice";
import { QueueNotice } from "@/server/queue-notice";
import type { NoticeDeps } from "@/server/queue-notice";
import { jobSpec, runOf } from "@/test/kit";
import { parseServerMessage } from "../../../../electron/lib.cjs";

const ENDS = ["done", "failed", "stopped", "interrupted"] as const satisfies readonly RunStatus[];
const aRun = fc.record({ end: fc.constantFrom(...ENDS), saved: fc.nat(2000), whose: fc.constantFrom("user", "user", "user", "schedule", "phone", "preview"), lasts: fc.integer({ min: 0, max: 4 }), startsAt: fc.nat(6) });

describe("what Windows is told of the downloads", () => {
  holds("the downloads the user started make one notice, after the last of them, and the bar is gone then", [fc.array(aRun, { minLength: 1, maxLength: 6 })], async (plan) => {
    const runs = new Map<string, Run>();
    const posts: { at: number; message: Parameters<NoticeDeps["post"]>[0] }[] = [];
    let time = 0;
    const notice = new QueueNotice({ read: async (id) => runs.get(id), post: (message) => posts.push({ at: time, message }) });
    for (; time < 14; time += 1) {
      for (const [n, { startsAt, whose, lasts, end, saved }] of plan.entries()) {
        const id = `run${n}`;
        if (time === startsAt) {
          const run = runOf(id, jobSpec({ account: id, simulate: whose === "preview" }), { status: "running", ...(whose === "schedule" ? { scheduled: true } : {}), ...(whose === "phone" ? { remote: true } : {}) });
          runs.set(id, run);
          notice.add(run);
        }
        if (time === startsAt + lasts) runs.set(id, { ...runs.get(id)!, status: end, counts: { saved, skipped: 0, failed: 0 } });
      }
      await notice.tick();
      const under = plan.some(({ whose, startsAt, lasts }) => whose === "user" && startsAt <= time && time < startsAt + lasts);
      const bar = posts.findLast(({ message }) => message.kind === "queue-progress")?.message;
      expect(bar?.kind === "queue-progress" && bar.value !== -1).toBe(under);
    }
    const told = posts.filter(({ message }) => message.kind === "queue-ended");
    const mine = plan.filter(({ whose }) => whose === "user");
    if (mine.every(({ end }) => end === "stopped")) expect(told).toEqual([]);
    for (const { at } of told) expect(mine.some(({ startsAt, lasts }) => startsAt <= at && at < startsAt + lasts)).toBe(false);
    // Every one that ended by itself is in one of them.
    const named = mine.filter(({ end }) => end !== "stopped").length;
    const counted = told.reduce((sum, { message }) => sum + (message.kind === "queue-ended" ? Number(/^(\d+) downloads ended/.exec(message.body)?.[1] ?? 1) : 0), 0);
    expect(counted).toBe(named);
  });

  holds("the bar never leaves 0 to 1, and is there exactly while something is under way", [fc.array(fc.record({ status: fc.constantFrom<RunStatus>("queued", "running", ...ENDS), processed: fc.option(fc.nat(500)), total: fc.nat(300) }), { maxLength: 5 })], (plan) => {
    const batch = plan.map(({ status, processed, total }, n) => runOf(`r${n}`, jobSpec(), { status, ...(processed === null ? {} : { progress: { processed, total } as Run["progress"] }) }));
    const fraction = batchFraction(batch);
    expect(fraction === undefined).toBe(!batch.some((run) => isActiveStatus(run.status)));
    if (typeof fraction === "number") expect(fraction >= 0 && fraction < 1).toBe(true);
  });

  it("says it in words, and the shell takes nothing else", () => {
    const ended = (account: string, status: RunStatus, saved: number, failed = 0) => runOf(account, jobSpec({ account }), { status, counts: { saved, skipped: 0, failed } });
    expect(batchNotice([ended("alice", "done", 1200)])).toBe("alice finished: 1,200 new files.");
    expect(batchNotice([ended("alice", "done", 0)])).toBe("alice finished: nothing new.");
    expect(batchNotice([ended("alice", "failed", 1)])).toBe("alice failed after 1 new file. Open History to see why.");
    expect(batchNotice([ended("alice", "done", 3, 1), ended("bob", "failed", 0), ended("carol", "stopped", 9)])).toBe("2 downloads ended: 3 new files, 1 failed, 1 file couldn't be downloaded.");
    expect(parseServerMessage({ kind: "queue-ended", body: " x " })).toEqual({ kind: "queue-ended", body: "x" });
    expect(parseServerMessage({ kind: "scheduled-pass", body: "x" })).toEqual({ kind: "scheduled-pass", body: "x" });
    expect(parseServerMessage({ kind: "queue-progress", value: null })).toEqual({ kind: "queue-progress", value: 2 });
    expect(parseServerMessage({ kind: "queue-progress", value: -1 })).toEqual({ kind: "queue-progress", value: -1 });
    for (const wrong of [null, "shutdown-done", { kind: "queue-ended", body: "" }, { kind: "queue-progress", value: "1" }, { kind: "queue-progress", value: NaN }, { kind: "quit" }]) expect(parseServerMessage(wrong)).toBeNull();
  });
});

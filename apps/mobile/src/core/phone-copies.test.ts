import { describe, expect, it } from "vitest";
import { afterOutcome, EMPTY_QUEUE, failed, gaveUpOn, givenUp, MOST_TRIES, MOST_WAITING, parseQueue, waitingLine, withJob, withoutJob } from "./phone-copies";
import type { PhoneJob } from "./phone-copies";

const job = (id: string, change: Partial<PhoneJob> = {}): PhoneJob => ({
  id,
  file: { id: `alice/${id}.mp4`, account: "alice", folder: "", filename: `${id}.mp4`, v: "v1", size: 10 },
  addedAt: 1,
  tries: 0,
  ...change,
});

describe("the videos waiting for this phone to save its smoothing", () => {
  it("reads back what was written, and drops what it can't read", () => {
    const queue = withJob(withJob(EMPTY_QUEUE, job("a")), job("b"));
    expect(parseQueue(JSON.stringify(queue))).toEqual(queue);
    expect(parseQueue(JSON.stringify({ jobs: [job("a"), { id: "b" }, null], givenUp: { c: "s", d: 3 } }))).toEqual({ jobs: [job("a")], givenUp: { c: "s" } });
    for (const text of [null, "", "{", "[]", "3"]) expect(parseQueue(text)).toEqual(EMPTY_QUEUE);
  });

  it("holds each video once, the oldest first, and no more than its limit", () => {
    const queue = withJob(withJob(EMPTY_QUEUE, job("a")), job("a", { addedAt: 2 }));
    expect(queue.jobs).toEqual([job("a")]);
    let many = EMPTY_QUEUE;
    for (let index = 0; index <= MOST_WAITING; index++) many = withJob(many, job(`v${index}`));
    expect(many.jobs).toHaveLength(MOST_WAITING);
    expect(many.jobs[0]!.id).toBe("v1");
    expect(withoutJob(queue, "a").jobs).toEqual([]);
  });

  it("gives up on one that keeps failing, at the settings it failed at", () => {
    let queue = withJob(EMPTY_QUEUE, job("a"));
    for (let tries = 1; tries < MOST_TRIES; tries++) {
      queue = failed(queue, "a", "s1");
      expect(queue.jobs[0]!.tries).toBe(tries);
    }
    queue = failed(queue, "a", "s1");
    expect(queue.jobs).toEqual([]);
    expect(gaveUpOn(queue, "a", "s1")).toBe(true);
    expect(gaveUpOn(queue, "a", "s2")).toBe(false);
    expect(givenUp(withJob(EMPTY_QUEUE, job("b")), "b", "s1")).toEqual({ jobs: [], givenUp: { b: "s1" } });
  });

  it("knows which answers end a video's wait", () => {
    expect(afterOutcome("kept")).toBe("done");
    expect(afterOutcome("pinned")).toBe("done");
    for (const outcome of ["tooBig", "notNeeded", "unsupported"] as const) expect(afterOutcome(outcome)).toBe("giveUp");
    for (const outcome of ["busy", "charger", "wifi", "hot", "stopped"] as const) expect(afterOutcome(outcome)).toBe("wait");
  });

  it("says plainly what the videos wait for", () => {
    expect(waitingLine(0, null, null)).toBeNull();
    expect(waitingLine(1, 0.426, null)).toBe("Saving a video now, 42%.");
    expect(waitingLine(3, 0.5, null)).toBe("Saving a video now, 50%, then 2 more.");
    expect(waitingLine(1, null, "charger")).toBe("1 video waits until this phone is plugged in.");
    expect(waitingLine(2, null, "busy")).toBe("2 videos wait while a smoothed video plays.");
    expect(waitingLine(2, null, "hot")).toBe("2 videos wait until this phone cools down.");
    expect(waitingLine(1, null, "wifi")).toBe("1 video waits for Wi-Fi, as Download over says.");
    expect(waitingLine(2, null, null)).toBe("2 videos wait to be saved.");
  });
});

import { describe, expect, it } from "vitest";
import type { ProcessResult } from "@/server/runner";
import { startWorkers } from "@/server/workers";

/** Workers that end only when told to, and a clock that a test moves by letting each wait pass at once. */
function setUp(count: number) {
  const ends: ((result: ProcessResult) => void)[] = [];
  const waits: number[] = [];
  const starters = Array.from({ length: count }, () => () => {
    const done = new Promise<ProcessResult>((resolve) => ends.push(resolve));
    return { pid: ends.length, done, stop: async () => ends.forEach((end) => end({ exitCode: null })) };
  });
  const wait = async (ms: number) => {
    waits.push(ms);
    await new Promise((resolve) => setImmediate(resolve));
  };
  const settle = async () => {
    for (let i = 0; i < 600; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  return { ends, waits, starters, wait, settle };
}

describe("startWorkers", () => {
  it("starts all 128, the first few a second apart and the rest closer together", async () => {
    const { ends, waits, starters, wait, settle } = setUp(128);
    const handle = startWorkers(starters, 1000, wait, () => true);
    await settle();
    expect(ends).toHaveLength(128);
    expect(waits.slice(0, 5)).toEqual([1000, 1000, 1000, 400, 400]);
    ends.forEach((end) => end({ exitCode: 0 }));
    expect(await handle.done).toEqual({ exitCode: 0 });
  });

  it("holds the rest back while memory is short, and leaves none out", async () => {
    const { ends, starters, wait, settle } = setUp(7);
    const handle = startWorkers(starters, 0, wait, () => false);
    await settle();
    expect(ends).toHaveLength(4);
    // One at a time from there: each starts when nothing else runs any more.
    ends.slice(0, 4).forEach((end) => end({ exitCode: 0 }));
    await settle();
    expect(ends).toHaveLength(5);
    ends[4]!({ exitCode: 0 });
    await settle();
    ends[5]!({ exitCode: 0 });
    await settle();
    ends[6]!({ exitCode: 1 });
    expect(await handle.done).toEqual({ exitCode: 1 });
  });

  it("starts nothing more once stopped, also while it waits for memory", async () => {
    const { ends, starters, wait, settle } = setUp(20);
    const handle = startWorkers(starters, 0, wait, () => false);
    await settle();
    await handle.stop();
    await handle.done;
    expect(ends).toHaveLength(4);
  });
});

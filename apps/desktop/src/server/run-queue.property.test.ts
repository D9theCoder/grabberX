import { setImmediate as turn } from "node:timers/promises";
import { beforeAll, expect, vi } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import type { Run, RunStatus, StreamEvent } from "@grabberx/shared/lib/spec";
import type { ProcessResult, StartProcess } from "@/server/runner";
import { deferred, fileSandbox, jobSpec, settingsOf } from "@/test/kit";

const slow = vi.hoisted(() => ({ write: async (_path?: unknown) => {} }));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  const mkdir = (async (...args: Parameters<typeof actual.mkdir>) => {
    await slow.write(args[0]);
    return actual.mkdir(...args);
  }) as typeof actual.mkdir;
  return { ...actual, default: { ...actual, mkdir }, mkdir };
});
vi.mock("@/server/part-watch", async (original) => {
  const actual = await original<typeof import("@/server/part-watch")>();
  class PartWatcher extends actual.PartWatcher {
    override async watch() {
      await slow.write();
    }
  }
  return { ...actual, PartWatcher };
});
vi.mock("@/server/store", async (original) => {
  const actual = await original<typeof import("@/server/store")>();
  return {
    ...actual,
    saveRun: async (run: Run) => {
      await slow.write();
      await actual.saveRun(run);
    },
  };
});

const box = fileSandbox();
let queues: typeof import("@/server/run-queue");
let store: typeof import("@/server/store");
beforeAll(async () => {
  store = await import("@/server/store");
  queues = await import("@/server/run-queue");
  // The app's own queue ends the downloads it finds left over when it is made. Unfinished, that ended the ones of these rules.
  await queues.runQueue.whenReady();
});

const NEXT: Record<RunStatus, RunStatus[]> = {
  queued: ["running", "stopped"],
  running: ["running", "stopping", "done", "failed"],
  // Failed when it had failed by itself before the Stop.
  stopping: ["stopping", "stopped", "failed"],
  done: [],
  failed: [],
  stopped: [],
  interrupted: [],
};

/** In quarters of a millisecond, about what a write to the disk takes: a timer of Windows waits 15 ms at least. */
const wait = async (quarters: number) => {
  for (const end = performance.now() + quarters / 4; performance.now() < end; ) await turn();
};
async function until(check: () => unknown, ms = 5000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await turn()) if (await check()) return true;
  return false;
}

const pause = fc.integer({ min: 0, max: 12 });
const act = fc.oneof(
  { weight: 4, arbitrary: fc.record({ do: fc.constant("add" as const), page: fc.constantFrom(1, 1, 2, 3), steps: fc.constantFrom(1, 2), pause }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant("end" as const), pick: fc.nat(3), exitCode: fc.constantFrom(0, 0, 1), pause }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant("stop" as const), back: fc.constantFrom(0, 0, 0, 1, 2, 4), pause }) },
);

type Act = { do: "add"; page: number; steps: number; pause: number } | { do: "end"; pick: number; exitCode: number; pause: number } | { do: "stop"; back: number; pause: number };
const add = (page: number, pause = 0, steps = 1): Act => ({ do: "add", page, steps, pause });
const end = (pick: number, pause = 0, exitCode = 0): Act => ({ do: "end", pick, exitCode, pause });
const stop = (back: number, pause = 0): Act => ({ do: "stop", back, pause });

/**
 * Random downloads of three pages, stopped and ended in any order, while every write to the disk takes a moment. The
 * checks are what each fix of the queue promised: no download starts after its Stop, two never share a folder (also not
 * while a finished one still moves its file), and what the disk says is what happened.
 */
holds("the queue keeps its promises in whatever order things happen", [fc.integer({ min: 1, max: 3 }), fc.array<Act>(act, { minLength: 3, maxLength: 14 }), fc.array(fc.nat(12), { minLength: 1, maxLength: 7 })], async (concurrency, acts, delays) => {
  let writes = 0;
  slow.write = async () => void (await wait(delays[writes++ % delays.length]!));
  const going = new Map<string, (result: ProcessResult) => void>();
  const moving = new Set<string>();
  const stopped = new Set<string>();
  const started: string[] = [];
  const problems: string[] = [];
  const check = (fine: boolean, text: string) => void (fine || problems.push(text));

  const start: StartProcess = ({ argv }) => {
    const page = argv.at(-1)!;
    const done = deferred<ProcessResult>();
    check(!going.has(page), `two downloads in the folder of ${page}`);
    check(!moving.has(page), `a download started in ${page} while the last one still moved its file`);
    check(going.size + moving.size < concurrency, "more downloads at once than allowed");
    going.set(page, done.resolve);
    started.push(page);
    void done.promise.then(() => going.delete(page));
    return { pid: 1, done: done.promise, stop: async () => done.resolve({ exitCode: null }) };
  };
  const queue = new queues.RunQueue({
    getSettings: async () => settingsOf({ mediaRoot: box.media, concurrency, minFreeGB: 1 }),
    freeGB: async () => (await slow.write(), 100),
    startProcess: start,
    probeTotal: async () => undefined,
    settleSingle: async (run) => {
      moving.add(run.spec.account);
      await wait(20);
      moving.delete(run.spec.account);
      return null;
    },
    pageReader: async () => null,
    browser: () => null,
  });

  const runs: Run[] = [];
  /** For each run, the ones of its folder that had been accepted when it was asked for. */
  const before = new Map<string, Run[]>();
  const seen = new Map<string, RunStatus[]>();
  const waiting: Promise<unknown>[] = [];
  for (const step of acts) {
    if (step.do === "add") {
      const accepted = [...runs];
      waiting.push(
        queue.enqueue(jobSpec({ site: "url", account: `https://site.example/p${step.page}` }, step.steps === 2 ? { range: 5 } : {})).then((run) => {
          runs.push(run);
          before.set(run.id, accepted.filter((other) => folderNameFor(other.spec) === folderNameFor(run.spec)));
          const list: RunStatus[] = [queue.get(run.id)!.status];
          seen.set(run.id, list);
          queue.subscribe(run.id, (event: StreamEvent) => void (event.t === "status" && list.push(event.status)));
        }),
      );
    } else if (step.do === "end") {
      const page = [...going.keys()][step.pick % Math.max(1, going.size)];
      if (page) going.get(page)!({ exitCode: step.exitCode });
    } else if (runs.length > 0) {
      const run = runs.at(-1 - (step.back % runs.length))!;
      const was = queue.get(run.id)!.status;
      waiting.push(
        queue.stop(run.id).then((did) => {
          if (did && was === "queued") stopped.add(run.id);
          check(!did || queues.isTerminalStatus(queue.get(run.id)!.status), "Stop answered before the download had ended");
        }),
      );
    }
    await wait(step.pause);
  }
  let open = waiting.length;
  for (const each of waiting) void each.finally(() => open--);
  const stopping = () => queue.list().some((run) => run.status === "stopping");
  check(await until(() => !stopping()), "a stopped download went on");
  const allOver = await until(() => {
    for (const end of going.values()) end({ exitCode: 0 });
    return open === 0 && queue.list().length === 0 && going.size + moving.size === 0;
  });
  check(allOver, "something never ended");

  check(new Set(runs.map(({ id }) => id)).size === runs.length, "two runs with one id");
  for (const run of runs) {
    const end = queue.get(run.id)!;
    const steps = seen.get(run.id)!;
    check(queues.isTerminalStatus(end.status), `left ${end.status}`);
    check(steps.every((status, at) => at === 0 || status === steps[at - 1] || NEXT[steps[at - 1]!].includes(status)), `went ${steps.join(" → ")}`);
    if (stopped.has(run.id) && end.startedAt === undefined) check(end.status === "stopped", `stopped in the line, yet ${end.status}`);
    // The record is written behind the status, never past it.
    let onDisk: string | undefined;
    const written = await until(async () => (onDisk = (await store.getRun(run.id))?.status) === end.status, 20_000);
    check(written, `the disk said ${onDisk} and never ${end.status}`);
  }
  const startOf = (run: Run) => Date.parse(queue.get(run.id)!.startedAt ?? "");
  const ran = runs.filter((run) => Number.isFinite(startOf(run)));
  // A Stop can still land between a run's start and its process, and a failed step ends the run.
  const least = ran.reduce((sum, { id, steps }) => sum + (queue.get(id)!.status === "done" ? steps.length : queue.get(id)!.status === "failed" ? 1 : 0), 0);
  check(started.length <= ran.reduce((sum, { steps }) => sum + steps.length, 0) && started.length >= least, `${started.length} processes for ${ran.length} runs`);
  for (const run of ran) check(before.get(run.id)!.every((other) => !(startOf(other) > startOf(run))), "a later request went first");
  expect(problems).toEqual([]);
  await store.clearFinishedRuns();
}, {
  runs: 80,
  timeout: 60_000,
  examples: [
    // A folder that became free while another download started: its second download went before its first.
    [2, [add(3), add(1), add(1, 6), add(2), add(1), add(1, 6), add(1)], [0]],
    [2, [add(1, 1), add(1, 5), add(1, 9), add(2, 3, 2), add(3, 8, 2), stop(2, 10), add(3), add(1, 2), add(1, 10), end(2, 11), add(2, 12, 2), stop(4), stop(0, 9), stop(2, 6)], [8]],
    [2, [add(1, 3), add(2, 2), add(2, 8), add(2), add(1, 2, 2), end(2, 3), end(1, 1), add(1, 1, 2), stop(4), add(1, 11, 2), add(2, 3, 2)], [0, 9]],
    [3, [add(1, 7, 2), stop(4, 11), end(3, 1, 1), add(1, 1, 2), stop(0, 8)], [10, 10, 11, 9, 11, 0]],
  ],
});

/** The moment itself, without any luck: the folder becomes free exactly while another download is being started. */
holds("the download that waits longest for a folder gets it, also when it becomes free while another one starts", [fc.integer({ min: 1, max: 3 }), fc.integer({ min: 1, max: 3 })], async (sooner, later) => {
  const ends = new Map<string, () => void>();
  const order: string[] = [];
  const queue = new queues.RunQueue({
    getSettings: async () => settingsOf({ mediaRoot: box.media, concurrency: 2 }),
    startProcess: ({ argv }) => {
      const done = deferred<ProcessResult>();
      ends.set(argv.at(-1)!, () => done.resolve({ exitCode: 0 }));
      return { pid: 1, done: done.promise, stop: async () => done.resolve({ exitCode: null }) };
    },
    probeTotal: async () => undefined,
    settleSingle: async () => null,
    pageReader: async () => null,
    browser: () => null,
  });
  const page = (name: string) => `https://site.example/${name}`;
  const ask = async (name: string) => {
    const run = await queue.enqueue(jobSpec({ site: "url", account: page(name) }));
    queue.subscribe(run.id, (event: StreamEvent) => void (event.t === "status" && event.status === "running" && order.push(run.id)));
    return run.id;
  };
  slow.write = async () => {};
  const over = (id: string) => queues.isTerminalStatus(queue.get(id)!.status);
  const first = await ask("shared");
  const other = await ask("other");
  const waiting: string[] = [];
  for (let at = 0; at < sooner; at += 1) waiting.push(await ask("shared"));
  await ask("third");
  for (let at = 0; at < later; at += 1) waiting.push(await ask("shared"));
  await until(() => ends.size === 2);
  let hit = false;
  slow.write = async (path) => {
    if (hit || path !== box.media || !over(other)) return;
    hit = true;
    ends.get(page("shared"))!();
    await until(() => over(first));
    await wait(20);
  };
  ends.get(page("other"))!();
  await until(() => {
    if (hit) for (const end of ends.values()) end();
    return queue.list().length === 0;
  });
  expect(hit).toBe(true);
  expect(order.filter((id) => waiting.includes(id))).toEqual(waiting);
  await store.clearFinishedRuns();
}, { runs: 9 });

/**
 * A site gallery-dl doesn't know has its page read, and one that checks for a real person is opened in their browser. Each
 * answer takes a while, and Stop can land in any of them.
 */
holds("a Stop ends a download whose page is read another way, whatever it waits for", [fc.constantFrom("passed" as const, "waited" as const, "opened" as const, "none" as const), fc.nat(120), fc.array(fc.nat(12), { minLength: 1, maxLength: 7 })], async (answer, stopAfter, delays) => {
  let waits = 0;
  const pauseABit = () => wait(delays[waits++ % delays.length]!);
  slow.write = pauseABit;
  const address = "https://site.example/checked";
  let started = 0;
  const problems: string[] = [];
  let stopAnswered = false;
  const queue = new queues.RunQueue({
    getSettings: async () => settingsOf({ mediaRoot: box.media }),
    startProcess: ({ argv, onEvent }) => {
      started += 1;
      if (stopAnswered) problems.push("a process started after Stop had answered");
      const reads = argv.at(-1)!.startsWith("page:");
      onEvent({ t: "log", level: "error", line: reads ? `[page][error] ChallengeError: 403 Forbidden for '${address}'` : `[gallery-dl][error] Unsupported URL '${address}'` });
      return { pid: started, done: pauseABit().then(() => ({ exitCode: reads ? 8 : 64 })), stop: async () => {} };
    },
    probeTotal: async () => undefined,
    pageReader: async () => (await pauseABit(), { extractors: "x", ffmpeg: "x" }),
    browser: () => async () => (await pauseABit(), "check"),
    askPerson: async () => (await pauseABit(), answer),
  });
  const run = await queue.enqueue(jobSpec({ site: "url", account: address }, { cookies: { browser: "firefox" } }));
  const steps: RunStatus[] = [queue.get(run.id)!.status];
  queue.subscribe(run.id, (event: StreamEvent) => void (event.t === "status" && steps.push(event.status)));
  await wait(stopAfter);
  const did = await queue.stop(run.id);
  stopAnswered = true;
  expect(await until(() => queues.isTerminalStatus(queue.get(run.id)!.status)), `left ${queue.get(run.id)!.status}`).toBe(true);
  if (did) expect(["stopped", "failed"]).toContain(queue.get(run.id)!.status);
  expect(steps.every((status, at) => at === 0 || status === steps[at - 1] || NEXT[steps[at - 1]!].includes(status)), steps.join(" → ")).toBe(true);
  expect(problems).toEqual([]);
  await until(async () => (await store.getRun(run.id))?.status === queue.get(run.id)!.status);
  await store.clearFinishedRuns();
}, { runs: 80, timeout: 60_000 });

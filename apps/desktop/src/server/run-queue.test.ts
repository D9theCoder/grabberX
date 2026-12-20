import { spawn } from "node:child_process";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobSpec, Run, RunEvent, RunStatus, Settings } from "@grabberx/shared/lib/spec";
import type { ProcessResult, StartProcess } from "@/server/runner";
import type { RunQueue } from "@/server/run-queue";
import { deferred, jobSpec, makeSandbox, put, runOf, settingsOf, until, fileSandbox } from "@/test/kit";

vi.mock("@grabberx/shared/lib/sites", () => ({
  validateAccount: (_site: string, input: string) => ({ ok: true, account: input }),
  folderNameFor: (spec: { account: string; folder?: string }) => spec.folder ?? spec.account,
  siteForUrl: () => undefined,
  SITES: [{ id: "x", label: "X" }],
}));

vi.mock("@grabberx/shared/lib/command", () => {
  const workersFor = (spec: JobSpec, label: string) =>
    spec.advanced.parallel
      ? Array.from({ length: spec.advanced.parallel }, (_, index) => [label, spec.account, `w${index + 1}`])
      : undefined;
  return {
    WORKER_PARTS_DIR: ".gather-parts",
    stepTargetDirs: (spec: JobSpec, settings: Settings, label: string) => [
      `${settings.mediaRoot}/${spec.account}/${label === "videos" ? "Video" : "Image"}`,
    ],
    buildCommand: (spec: JobSpec) =>
      ["images", "videos"].map((label) => ({ label, argv: [label, spec.account], workers: workersFor(spec, label) })),
  };
});

vi.mock("@grabberx/shared/lib/parse-line", () => ({
  parseLine: () => null,
  classifyError: (line: string) => (line.includes("login") ? "auth" : null),
}));

const hooks = vi.hoisted(() => ({
  /** Runs inside the mocked `saveRun`, before the real write, to hold a status write open or make it fail. */
  beforeSave: undefined as undefined | ((run: { id: string; status: string; stepIndex: number }) => Promise<void> | void),
  /** Runs inside the mocked `mkdir` before the real one, to hold the queue's mkdir open. */
  beforeMkdir: undefined as undefined | ((path: string) => Promise<void> | void),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const mkdir = (async (...args: Parameters<typeof actual.mkdir>) => {
    await hooks.beforeMkdir?.(String(args[0]));
    return actual.mkdir(...args);
  }) as typeof actual.mkdir;
  return { ...actual, default: { ...actual, mkdir }, mkdir };
});

vi.mock("@/server/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/store")>();
  return {
    ...actual,
    pruneRuns: vi.fn(actual.pruneRuns),
    saveRun: vi.fn(async (run: Parameters<typeof actual.saveRun>[0]) => {
      await hooks.beforeSave?.(run);
      await actual.saveRun(run);
    }),
  };
});

let queueModule: typeof import("@/server/run-queue");
let store: typeof import("@/server/store");
fileSandbox();
let media = "";

beforeAll(async () => {
  // The singleton runs markInterrupted on import, so GATHER_HOME must point into the sandbox first.
  queueModule = await import("@/server/run-queue");
  store = await import("@/server/store");
});

beforeEach(async () => {
  vi.mocked(store.pruneRuns).mockClear();
  hooks.beforeSave = undefined;
  hooks.beforeMkdir = undefined;
  // A state folder and library of its own, removed with the file's sandbox.
  const own = await makeSandbox();
  media = own.media;
  return async () => {
    // A queue reads the runs of whatever state folder is current, so one still starting would touch the next test's.
    await Promise.all(made.splice(0).map((queue) => queue.whenReady()));
    await own.remove();
  };
});

const spec = (account = "username", overrides: Partial<JobSpec> = {}) => jobSpec({ account, ...overrides });
const parallel = (count: number, overrides: Partial<JobSpec> = {}) => jobSpec(overrides, { parallel: count });
const leftover = (account: string, status: RunStatus) => runOf(`2026-11-11T09-00-00_${account}`, spec(account), { status });

/** A process that reports `events` and has already finished. */
const instant =
  (result: ProcessResult = { exitCode: 0 }, events: RunEvent[] = [], seen: string[][] = []): StartProcess =>
  (options) => {
    seen.push(options.argv);
    for (const event of events) options.onEvent(event);
    return { pid: seen.length, done: Promise.resolve(result), stop: async () => {} };
  };

/** Processes that stay running until the test finishes them or the queue stops them. */
function controlled() {
  const waiting: Array<(result: ProcessResult) => void> = [];
  const calls: { argv: string[]; cwd: string }[] = [];
  const start: StartProcess = ({ argv, cwd }) => {
    calls.push({ argv, cwd });
    const done = deferred<ProcessResult>();
    waiting.push(done.resolve);
    return { pid: 1000 + calls.length, done: done.promise, stop: async () => done.resolve({ exitCode: null }) };
  };
  /** Waits for the nth process to start, then ends the oldest one. */
  const finish = async (nth: number) => {
    await until(() => calls.length >= nth);
    waiting.shift()!({ exitCode: 0 });
  };
  return { start, calls, finish };
}

type Deps = Partial<ConstructorParameters<typeof queueModule.RunQueue>[0]>;

const made: RunQueue[] = [];

function makeQueue(start: StartProcess, deps: Deps = {}, extra: Partial<Settings> = {}): RunQueue {
  const queue = new queueModule.RunQueue({
    getSettings: async () => settingsOf({ mediaRoot: media, ...extra }),
    startProcess: start,
    probeTotal: async () => undefined,
    staggerMs: 50,
    tickMs: 100,
    ...deps,
  });
  made.push(queue);
  return queue;
}

const statusIs = (queue: RunQueue, run: Run, status: RunStatus) => until(() => queue.get(run.id)?.status === status, 10_000);
const stored = async (run: Run) => store.getRun(run.id);
const log = async (run: Run) => (await store.readLogTail(run.id)).text;

/** Holds the first `count` record writes that match; `started` resolves once they are all being written. */
function holdSaves(match: (run: { id: string; status: string; stepIndex: number }) => boolean, count = 1) {
  const started = deferred();
  const held = deferred();
  const ids: string[] = [];
  hooks.beforeSave = async (run) => {
    if (ids.length >= count || !match(run)) return;
    ids.push(run.id);
    if (ids.length === count) started.resolve();
    await held.promise;
  };
  return { ids, started: started.promise, release: held.resolve };
}

describe("canStart", () => {
  it.each([
    { running: [], limit: 1, expected: true },
    { running: ["other"], limit: 1, expected: false },
    { running: ["other"], limit: 2, expected: true },
    { running: ["username"], limit: 3, expected: false },
    { running: ["a", "b"], limit: 2, expected: false },
    { running: ["a", "b"], limit: 3, expected: true },
  ])("with $running running and limit $limit is $expected", ({ running, limit, expected }) => {
    const active = running.map((account) => leftover(account, "running"));
    expect(queueModule.canStart(leftover("username", "queued"), active, limit)).toBe(expected);
  });
});

describe("RunQueue", () => {
  it("runs the steps in order, accumulates counts and persists the run", async () => {
    const batches: RunEvent[][] = [
      [
        { t: "file", kind: "saved", path: "Image/a.jpg" },
        { t: "file", kind: "skipped", path: "Image/b.jpg" },
        { t: "log", level: "error", line: "[twitter][error] boom" },
      ],
      [{ t: "file", kind: "saved", path: "Video/c.mp4" }],
    ];
    let call = 0;
    const queue = makeQueue((options) => {
      options.onRaw("stdout", "gallery-dl line");
      for (const event of batches[call++] ?? []) options.onEvent(event);
      return { pid: call, done: Promise.resolve({ exitCode: 0 }), stop: async () => {} };
    });
    const enqueued = await queue.enqueue(spec());
    await statusIs(queue, enqueued, "done");
    // The queue marks the run done in memory before the final record write lands.
    await until(async () => (await stored(enqueued))?.status === "done");

    const counts = { saved: 2, skipped: 1, failed: 1 };
    expect(queue.get(enqueued.id)).toMatchObject({ stepIndex: 1, counts, exitCode: 0, endedAt: expect.any(String) });
    expect(queue.get(enqueued.id)?.steps).toHaveLength(2);
    const snapshot = queue.snapshot(enqueued.id);
    expect(snapshot?.run.status).toBe("done");
    expect(snapshot?.events.at(-1)).toEqual({ t: "status", status: "done", stepIndex: 1 });
    expect(snapshot?.events).toContainEqual({ t: "counts", ...counts });
    expect(await stored(enqueued)).toMatchObject({ status: "done", counts });
    expect(await log(enqueued)).toContain("gallery-dl line");
  });

  it("locks one run per account and honours the global limit", async () => {
    const proc = controlled();
    const queue = makeQueue(proc.start);
    const first = await queue.enqueue(spec());
    const statuses: Array<{ status: RunStatus; stepIndex: number }> = [];
    const unsubscribe = queue.subscribe(first.id, (event) => {
      if (event.t === "status") statuses.push({ status: event.status, stepIndex: event.stepIndex });
    });
    expect(queue.get(first.id)?.status).toBe("running");
    expect(queue.list().map((run) => run.id)).toEqual([first.id]);
    // The step lists its folder for leftover .part files before the process starts.
    await until(() => proc.calls.length === 1);
    expect(proc.calls).toEqual([{ argv: ["images", "username"], cwd: media }]);

    const second = await queue.enqueue(spec());
    const third = await queue.enqueue(spec("other"));
    expect(second.id).not.toBe(first.id);
    expect([queue.get(second.id)?.status, queue.get(third.id)?.status]).toEqual(["queued", "queued"]);
    expect([queue.queuePosition(second.id), queue.queuePosition(third.id)]).toEqual([1, 2]);
    expect(queue.findActive("username")?.id).toBe(first.id);
    expect(proc.calls).toHaveLength(1);

    await proc.finish(1);
    await proc.finish(2);
    await statusIs(queue, first, "done");
    await statusIs(queue, second, "running");
    unsubscribe();
    expect(statuses).toEqual([
      { status: "running", stepIndex: 1 },
      { status: "done", stepIndex: 1 },
    ]);
    expect(queue.queuePosition(second.id)).toBe(0);
    expect(queue.list().map((run) => run.id)).toEqual([second.id, third.id]);
    expect(queue.get(third.id)?.status).toBe("queued");

    expect(await queue.stop(third.id)).toBe(true);
    expect(queue.get(third.id)?.status).toBe("stopped");
    expect((await stored(third))?.status).toBe("stopped");
    expect(await queue.stop(third.id)).toBe(false);

    const seen: RunStatus[] = [];
    queue.subscribe(second.id, (event) => {
      if (event.t === "status") seen.push(event.status);
    });
    expect(await queue.stop(second.id)).toBe(true);
    expect(seen).toContain("stopping");
    expect(seen.at(-1)).toBe("stopped");
    expect(queue.get(second.id)?.status).toBe("stopped");
  });

  it("records a scheduled run and makes it wait for a manual run on the same account", async () => {
    const proc = controlled();
    const queue = makeQueue(proc.start);
    const manual = await queue.enqueue(spec());
    expect(queue.get(manual.id)?.scheduled).toBeUndefined();
    const scheduled = await queue.enqueue(spec(), { scheduled: true });
    expect(queue.get(scheduled.id)).toMatchObject({ scheduled: true, status: "queued" });
    expect(queue.findActive("username")?.id).toBe(manual.id);
    expect(proc.calls).toHaveLength(1);

    const settled = queue.waitFor(scheduled.id);
    // The manual run finishes its two steps, then the scheduled one starts.
    await proc.finish(1);
    await proc.finish(2);
    await until(() => proc.calls.length === 3);
    expect(queue.get(scheduled.id)?.status).toBe("running");
    await proc.finish(3);
    await proc.finish(4);
    expect(await settled).toMatchObject({ status: "done", scheduled: true });
    expect((await stored(scheduled))?.scheduled).toBe(true);
    // A finished run resolves at once, and an unknown id resolves empty instead of hanging.
    expect((await queue.waitFor(scheduled.id))?.status).toBe("done");
    expect(await queue.waitFor("2026-11-11T09-00-00_missing")).toBeUndefined();
  });

  it("gives two runs started in the same second distinct ids, even while both records are being written", async () => {
    const queue = makeQueue(controlled().start);
    // Neither run is registered while its record is written, so the id has to be claimed by the reservation,
    // not by `runs` or the file already existing.
    const hold = holdSaves((run) => run.status === "queued", 2);
    const pending = [queue.enqueue(spec()), queue.enqueue(spec())] as const;
    await hold.started;
    hold.release();
    const [first, second] = await Promise.all(pending);
    hooks.beforeSave = undefined;

    expect([...hold.ids].sort()).toEqual([first.id, second.id].sort());
    expect(first.id).not.toBe(second.id);
    expect(await store.listRuns()).toHaveLength(2);
    expect([(await stored(first))?.id, (await stored(second))?.id]).toEqual([first.id, second.id]);
    await queue.stop(second.id);
    await queue.stop(first.id);
  });

  it.each([
    ["their records are written in that order", false],
    ["overlapping enqueues finish saving in reverse", true],
  ])("starts runs of different folders in the order requested, not by folder name, when %s", async (_name, reversed) => {
    const proc = controlled();
    const queue = makeQueue(proc.start);
    await queue.enqueue(spec("busy_acct"));
    await until(() => proc.calls.length === 1);

    const hold = holdSaves((run) => reversed && run.id.endsWith("_zeta") && run.status === "queued");
    const zetaRequest = queue.enqueue(spec("zeta"));
    if (reversed) await hold.started;
    else await zetaRequest;
    const alpha = await queue.enqueue(spec("alpha"));
    hold.release();
    const zeta = await zetaRequest;
    hooks.beforeSave = undefined;
    expect([queue.queuePosition(zeta.id), queue.queuePosition(alpha.id)]).toEqual([1, 2]);

    await proc.finish(1);
    await proc.finish(2);
    await statusIs(queue, zeta, "running");
    expect(queue.get(alpha.id)?.status).toBe("queued");
    await queue.stop(alpha.id);
    await queue.stop(zeta.id);
  });

  it("stops active runs on shutdown and starts no queued run afterwards", async () => {
    const proc = controlled();
    const queue = makeQueue(proc.start);
    const first = await queue.enqueue(spec("first_acct"));
    const second = await queue.enqueue(spec("second_acct"));
    expect(queue.get(second.id)?.status).toBe("queued");
    await queue.shutdown();
    expect([queue.get(first.id)?.status, queue.get(second.id)?.status]).toEqual(["stopped", "queued"]);
    expect(proc.calls).toHaveLength(1);
  });

  it("starts waiting runs when the concurrency limit is raised", async () => {
    let concurrency = 1;
    const queue = makeQueue(controlled().start, { getSettings: async () => settingsOf({ mediaRoot: media, concurrency }) });
    const first = await queue.enqueue(spec("first_acct"));
    const second = await queue.enqueue(spec("second_acct"));
    expect(queue.get(second.id)?.status).toBe("queued");
    concurrency = 2;
    await queue.resume();
    await statusIs(queue, second, "running");
    await queue.stop(second.id);
    await queue.stop(first.id);
  });

  it("skips a run stopped while the queue was starting the one ahead of it", async () => {
    let concurrency = 1;
    const proc = controlled();
    const queue = makeQueue(proc.start, { getSettings: async () => settingsOf({ mediaRoot: media, concurrency }) });
    await queue.enqueue(spec("first_acct"));
    const second = await queue.enqueue(spec("second_acct"));
    const third = await queue.enqueue(spec("third_acct"));
    await until(() => proc.calls.length === 1);
    const started = deferred();
    const held = deferred();
    hooks.beforeMkdir = async (path) => {
      if (path !== media) return;
      hooks.beforeMkdir = undefined;
      started.resolve();
      await held.promise;
    };
    concurrency = 3;
    const resumed = queue.resume();
    await started.promise;
    expect(await queue.stop(third.id)).toBe(true);
    held.resolve();
    await resumed;
    await statusIs(queue, second, "running");
    await until(() => proc.calls.length === 2);
    expect(queue.get(third.id)?.status).toBe("stopped");
    await queue.stopAll();
    expect(proc.calls).toHaveLength(2);
  });

  it("starts no second step when Stop lands while the step-2 status is being saved", async () => {
    const proc = controlled();
    const queue = makeQueue(proc.start);
    const hold = holdSaves((run) => run.status === "running" && run.stepIndex === 1);
    const run = await queue.enqueue(spec());
    await proc.finish(1);
    await hold.started;
    const stopping = queue.stop(run.id);
    // Let stop() mark the request before the held write finishes; the flag is what must win.
    await new Promise((resolve) => setTimeout(resolve, 10));
    hold.release();
    expect(await stopping).toBe(true);
    expect(proc.calls).toHaveLength(1);
    expect(queue.get(run.id)?.status).toBe("stopped");
    expect((await stored(run))?.status).toBe("stopped");
  });

  it("stops a run whose Stop arrives while the first status write is still open", async () => {
    const proc = controlled();
    const queue = makeQueue(proc.start);
    const hold = holdSaves((run) => run.status === "running");
    const enqueued = queue.enqueue(spec());
    await hold.started;
    // Stop arrives while the "running" record is still being written and no process exists yet.
    const stopping = queue.stop(hold.ids[0]!);
    await new Promise((resolve) => setTimeout(resolve, 10));
    hold.release();
    const run = await enqueued;
    // The Stop waited for the real stop instead of resolving against a placeholder promise.
    expect(await stopping).toBe(true);
    expect(run.id).toBe(hold.ids[0]);
    expect(proc.calls).toHaveLength(0);
    expect(queue.get(run.id)?.status).toBe("stopped");
    expect((await stored(run))?.status).toBe("stopped");
  });

  it("starts no run whose Stop lands while the queue is still creating the media folder", async () => {
    const proc = controlled();
    const queue = makeQueue(proc.start);
    const started = deferred();
    const held = deferred();
    hooks.beforeMkdir = async (path) => {
      if (path !== media) return;
      hooks.beforeMkdir = undefined;
      started.resolve();
      await held.promise;
    };
    const enqueued = queue.enqueue(spec());
    await started.promise;
    // The pump has picked the run (it was still queued) and waits on the media root's mkdir.
    const waiting = queue.list().find((run) => run.status === "queued")!;
    expect(await queue.stop(waiting.id)).toBe(true);
    held.resolve();
    await enqueued;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(proc.calls).toHaveLength(0);
    expect(queue.get(waiting.id)?.status).toBe("stopped");
    expect((await stored(waiting))?.status).toBe("stopped");
  });

  it("leaves no run in memory when its record cannot be saved", async () => {
    const proc = controlled();
    const queue = makeQueue(proc.start);
    let attempted = "";
    hooks.beforeSave = (run) => {
      attempted = run.id;
      throw new Error("EPERM: operation not permitted, rename");
    };
    await expect(queue.enqueue(spec())).rejects.toThrow(/EPERM/);
    hooks.beforeSave = undefined;
    expect(attempted).not.toBe("");
    expect([queue.get(attempted), queue.snapshot(attempted)]).toEqual([undefined, undefined]);
    expect(queue.list()).toEqual([]);
    expect(await store.listRuns()).toEqual([]);
    expect(proc.calls).toHaveLength(0);

    // A later enqueue must not resurrect the run that the user was told could not start.
    const next = await queue.enqueue(spec("other"));
    await until(() => proc.calls.length === 1);
    expect(proc.calls.map((call) => call.argv)).toEqual([["images", "other"]]);
    expect(queue.list().map((run) => run.id)).toEqual([next.id]);
    expect(await queue.stop(next.id)).toBe(true);
  });

  it("sweeps .part files when a run is stopped", async () => {
    for (const name of ["a.jpg.part", "b.jpg.part-Frag3", "keep.jpg"]) await put(media, `username/Image/${name}`);
    const proc = controlled();
    const queue = makeQueue(proc.start);
    const run = await queue.enqueue(spec());
    await until(() => proc.calls.length === 1);
    expect(await queue.stop(run.id)).toBe(true);
    expect(queue.get(run.id)).toMatchObject({ status: "stopped", endedAt: expect.any(String) });
    expect(await readdir(join(media, "username", "Image"))).toEqual(["keep.jpg"]);
  });

  it("runs a parallel step as several workers, adds up their counts and cleans their part folders", async () => {
    const account = join(media, "username");
    await mkdir(join(account, ".gather-parts", "w1"), { recursive: true });
    const started: string[][] = [];
    const queue = makeQueue((options) => {
      started.push(options.argv);
      options.onRaw("stdout", "saved a file");
      options.onEvent({ t: "file", kind: "saved", path: `${options.argv[0]}/${options.argv[2]}.jpg` });
      return { pid: started.length, done: Promise.resolve({ exitCode: 0 }), stop: async () => {} };
    });
    const run = await queue.enqueue(parallel(2));
    await statusIs(queue, run, "done");
    expect(started).toEqual([
      ["images", "username", "w1"],
      ["images", "username", "w2"],
      ["videos", "username", "w1"],
      ["videos", "username", "w2"],
    ]);
    expect(queue.get(run.id)?.counts.saved).toBe(4);
    expect(await readdir(account)).toEqual(expect.arrayContaining(["Image", "Video"]));
    expect(await readdir(account)).not.toContain(".gather-parts");
    await until(async () => (await log(run)).includes("[2/2] saved a file"));
  }, 15_000);

  it("creates no folder for a parallel preview", async () => {
    const queue = makeQueue(instant());
    const run = await queue.enqueue(parallel(2, { simulate: true }));
    await statusIs(queue, run, "done");
    expect(await readdir(media)).not.toContain("username");
  }, 15_000);

  it("runs a parallel step as one process, and says why, when its folder cannot be created", async () => {
    // A file where the account folder should be makes creating "username/Image" fail.
    await writeFile(join(media, "username"), "");
    const started: string[][] = [];
    const queue = makeQueue(instant({ exitCode: 0 }, [], started));
    const run = await queue.enqueue(parallel(2));
    await statusIs(queue, run, "done");
    expect(started).toEqual([
      ["images", "username"],
      ["videos", "username"],
    ]);
    await until(async () => (await log(run)).includes("could not create the folder"));
  }, 15_000);

  const unlimited = { spend: async () => {}, limited: async () => {}, heldUntil: async () => null };

  it("holds a scheduled run while its site needs a rest, and starts one the user asked for", async () => {
    const proc = controlled();
    let freeAt: number | null = Date.now() + 1100;
    const budget = { ...unlimited, heldUntil: async () => freeAt };
    const queue = makeQueue(proc.start, { budget }, { concurrency: 2 });
    const held = await queue.enqueue(spec("held"), { scheduled: true });
    expect(queue.get(held.id)?.status).toBe("queued");
    expect(queue.holdOf(held.id)).toMatch(/^Waiting for X until \d\d:\d\d$/);
    const asked = await queue.enqueue(spec("asked"));
    await statusIs(queue, asked, "running");
    expect(queue.get(held.id)?.status).toBe("queued");
    freeAt = null;
    await statusIs(queue, held, "running");
    expect(queue.holdOf(held.id)).toBeUndefined();
    await queue.shutdown();
  });

  it("starts no download while the disk is low, but still runs a preview", async () => {
    const started: string[][] = [];
    let free = 1;
    const queue = makeQueue(instant(undefined, [], started), { freeGB: async () => free }, { minFreeGB: 2, concurrency: 2 });
    const run = await queue.enqueue(spec("big"));
    expect(queue.holdOf(run.id)).toBe("Waiting for disk space");
    expect(started).toEqual([]);
    await statusIs(queue, await queue.enqueue(spec("look", { simulate: true })), "done");
    expect(queue.get(run.id)?.status).toBe("queued");
    free = 5;
    await queue.resume();
    await statusIs(queue, run, "done");
  });

  it("tells the shared budget what a download asked for and when the site said no", async () => {
    const told: unknown[][] = [];
    const budget = { ...unlimited, spend: async (...args: unknown[]) => void told.push(["spend", ...args]), limited: async (...args: unknown[]) => void told.push(["limited", ...args]) };
    const files = Array.from({ length: 20 }, (_, i): RunEvent => ({ t: "file", kind: "skipped", path: `${i}.jpg` }));
    const queue = makeQueue(instant(undefined, [...files, { t: "wait", reason: "rateLimit", seconds: 600, attempt: 0, of: 0 }]), { budget });
    await statusIs(queue, await queue.enqueue(spec()), "done");
    expect(told).toEqual(expect.arrayContaining([["spend", "x", 2], ["spend", "x", 1], ["limited", "x", 600]]));
  });

  it("stops every started worker of a parallel step", async () => {
    const proc = controlled();
    const queue = makeQueue(proc.start);
    const run = await queue.enqueue(parallel(2));
    await until(() => proc.calls.length === 2);
    expect(await queue.stop(run.id)).toBe(true);
    expect(queue.get(run.id)?.status).toBe("stopped");
    expect(proc.calls).toHaveLength(2);
  });

  it.each([
    ["the exe is missing", { exitCode: null, spawnError: "ENOENT" }, [], { errorKind: "binaryMissing" }],
    [
      "a step exits non-zero, classifying its error line and skipping the rest",
      { exitCode: 1 },
      [{ t: "log", level: "error", line: "[twitter][error] login required" }],
      { errorKind: "auth", stepIndex: 0, counts: { saved: 0, skipped: 0, failed: 1 } },
    ],
  ] as const)("marks a run failed when %s", async (_name, result, events, expected) => {
    const queue = makeQueue(instant(result, [...events]));
    const run = await queue.enqueue(spec());
    await statusIs(queue, run, "failed");
    expect(queue.get(run.id)).toMatchObject(expected);
  });

  it("marks leftover runs interrupted on startup and sweeps their folders", async () => {
    await put(media, "username/Image/x.jpg.part");
    const runs = [leftover("username", "running"), leftover("other_account", "queued"), leftover("deleted_account", "running")];
    for (const run of runs) await store.saveRun(run);
    const queue = makeQueue(instant());
    await queue.whenReady();
    for (const run of runs) expect((await stored(run))?.status).toBe("interrupted");
    expect(await readdir(join(media, "username", "Image"))).toEqual([]);
    expect(queue.list()).toEqual([]);
  });

  it("refuses a run in a folder that is being moved or deleted, from any caller", async () => {
    const { FolderBusyError, movingFolders } = await import("@/server/folder-claims");
    const queue = makeQueue(instant());
    movingFolders().add("username");
    try {
      await expect(queue.enqueue(spec())).rejects.toBeInstanceOf(FolderBusyError);
      expect(queue.list()).toEqual([]);
    } finally {
      movingFolders().delete("username");
    }
  });

  it("drops a run whose folder was claimed for a move while its record was being saved", async () => {
    const { FolderBusyError, movingFolders } = await import("@/server/folder-claims");
    const queue = makeQueue(instant());
    await queue.whenReady();
    const saving = holdSaves((run) => run.status === "queued");
    const enqueued = queue.enqueue(spec()).catch((error: unknown) => error);
    await saving.started;
    movingFolders().add("username");
    try {
      saving.release();
      expect(await enqueued).toBeInstanceOf(FolderBusyError);
      expect(queue.list()).toEqual([]);
      expect(await store.getRun(saving.ids[0]!)).toBeUndefined();
    } finally {
      movingFolders().delete("username");
    }
  });

  it("leaves the runs of another live process alone", async () => {
    await put(media, "username/Image/x.jpg.part");
    const running = leftover("username", "running");
    await store.saveRun(running);
    // Another process holds the queue lock for this state folder, as a second server would.
    const address = store.queueLockAddress(process.env.GATHER_HOME!);
    const other = spawn(process.execPath, ["-e", `require("node:net").createServer().listen(${JSON.stringify(address)}, () => console.log("ready"))`]);
    try {
      await new Promise<void>((resolve, reject) => {
        other.stdout.once("data", () => resolve());
        other.once("exit", (code) => reject(new Error(`the lock holder exited with ${code}`)));
      });
      await makeQueue(instant()).whenReady();
      expect((await stored(running))?.status).toBe("running");
      expect(await readdir(join(media, "username", "Image"))).toEqual(["x.jpg.part"]);
    } finally {
      other.kill();
    }
  });

  it("prunes history after a run finishes", async () => {
    for (let hour = 0; hour < 12; hour += 1) {
      await store.saveRun(runOf(`2026-11-01T${String(hour).padStart(2, "0")}-00-00_old`, spec("old")));
    }
    const queue = makeQueue(instant(), {}, { historyRetention: 10 });
    const run = await queue.enqueue(spec());
    await statusIs(queue, run, "done");
    await until(() => vi.mocked(store.pruneRuns).mock.calls.length > 0);
    expect(store.pruneRuns).toHaveBeenCalledWith(10);
    await until(async () => (await store.listRuns(Number.MAX_SAFE_INTEGER)).length === 10);
  });

  it("adds up bytes across parallel workers and uses a probed total", async () => {
    await put(media, "username/Image/a.jpg", Buffer.alloc(2000));
    await put(media, "username/Image/b.jpg", Buffer.alloc(3000));
    const gate = deferred();
    let workers = 0;
    // Two processes report into one run, as the workers of a parallel step do.
    const queue = makeQueue(
      (options) => {
        options.onEvent({ t: "file", kind: "saved", path: `username/Image/${++workers === 1 ? "a" : "b"}.jpg` });
        return { pid: workers, done: gate.promise.then(() => ({ exitCode: 0 })), stop: async () => {} };
      },
      { probeTotal: async () => 100 },
    );
    const run = await queue.enqueue(spec("username", { media: "images" }));
    await until(() => (queue.get(run.id)?.counts.saved ?? 0) >= 1);
    await until(() => queue.get(run.id)?.progress?.total === 100);
    gate.resolve();
    await statusIs(queue, run, "done");
    // Reconciled from the probed estimate (100) to the 2 actual files downloaded when the run completed.
    expect(queue.get(run.id)?.progress).toMatchObject({ done: true, bytes: 5000, processed: 2, total: 2 });
    expect(queue.snapshot(run.id)?.events.some((event) => event.t === "progress")).toBe(true);
  });

  /** A single process that stays open, whose events the test sends itself. */
  function open() {
    const gate = deferred();
    const held: { worker?: Parameters<StartProcess>[0] } = {};
    const start: StartProcess = (options) => {
      held.worker ??= options;
      return { pid: 1, done: gate.promise.then(() => ({ exitCode: 0 })), stop: async () => {} };
    };
    return { start, held, finish: gate.resolve };
  }

  it("counts a file while its .part grows, and does not count it twice when it finishes", async () => {
    const imageDir = join(media, "username", "Image");
    // Left by an earlier run: seeded when the step starts, so it never counts as this run's download.
    await put(imageDir, "stale.jpg.part", Buffer.alloc(9000));
    const proc = open();
    const queue = makeQueue(proc.start);
    const run = await queue.enqueue(spec("username", { media: "images" }));
    await until(() => proc.held.worker);
    await put(imageDir, "big.mp4.part", Buffer.alloc(4000));
    await until(() => queue.get(run.id)?.progress?.bytes === 4000);
    await rm(join(imageDir, "big.mp4.part"));
    await put(imageDir, "big.mp4", Buffer.alloc(5000));
    proc.held.worker!.onEvent({ t: "file", kind: "saved", path: "username/Image/big.mp4" });
    proc.finish();
    await statusIs(queue, run, "done");
    expect(queue.get(run.id)?.progress?.bytes).toBe(5000);
  });

  it("asks for a fresh count once the run has passed the one it was given", async () => {
    const proc = open();
    const asks: Array<{ refresh?: boolean }> = [];
    const queue = makeQueue(proc.start, {
      probeTotal: async (_spec, _settings, _signal, options = {}) => {
        asks.push(options);
        return options.refresh ? 50 : 2;
      },
    });
    const run = await queue.enqueue(spec("username", { media: "images" }));
    await until(() => proc.held.worker && queue.get(run.id)?.progress?.total === 2);
    for (const id of ["101", "102", "103"]) {
      proc.held.worker!.onEvent({ t: "file", kind: "skipped", path: `username/Image/${id}_1.jpg` });
    }
    await until(() => queue.get(run.id)?.progress?.total === 50);
    expect(asks).toEqual([{}, { refresh: true }]);
    expect(queue.get(run.id)?.progress?.processed).toBe(3);
    proc.finish();
    await statusIs(queue, run, "done");
    expect(asks).toHaveLength(2);
  });

  it("records newestPostId from archive.sqlite3 when a cutoff-capable run finishes done, not on previews or failures", async () => {
    let exitCode = 0;
    const tweetId = "2120165612320411776";
    const queue = makeQueue(() => ({ pid: 1, done: Promise.resolve({ exitCode }), stop: async () => {} }), {
      readArchiveTip: async () => ({
        tweetId,
        timelineId: "2120999999999999999",
        instagramId: "4033139353696657192",
        fapelloId: "2466",
      }),
    });
    const finished = async (overrides: Partial<JobSpec>, status: RunStatus = "done") => {
      const run = await queue.enqueue(jobSpec({ media: "images", ...overrides }));
      await statusIs(queue, run, status);
      return run;
    };

    const normal = await finished({ account: "alice" });
    expect(queue.get(normal.id)?.newestPostId).toBe(tweetId);
    // The status flips in memory before the record is written, so the file can lag behind for a moment.
    await until(async () => (await stored(normal))?.newestPostId === tweetId);
    const insta = await finished({ account: "berryooon", site: "instagram" });
    expect(queue.get(insta.id)?.newestPostId).toBe("4033139353696657192");
    const fapello = await finished({ account: "https://fapello.com/takomayuyi/", folder: "fapello.com_takomayuyi", site: "url" });
    expect(queue.get(fapello.id)?.newestPostId).toBe("2466");
    expect(queue.get((await finished({ account: "bob", simulate: true })).id)?.newestPostId).toBeUndefined();
    exitCode = 1;
    expect(queue.get((await finished({ account: "carol" }, "failed")).id)?.newestPostId).toBeUndefined();
  });

  it("saves the observed downloadable post count to the total cache after a completed whole-account X run", async () => {
    const savedTotals: Array<[string, number]> = [];
    let exitCode = 0;
    const queue = makeQueue(
      (options) => {
        if (options.argv[0] === "images") {
          for (const id of ["1001", "1002", "1003"]) {
            options.onEvent({ t: "file", kind: "saved", path: `alice/Image/${id}_1.jpg` });
          }
        }
        return { pid: 1, done: Promise.resolve({ exitCode }), stop: async () => {} };
      },
      {
        probeTotal: async () => 300,
        readArchiveTip: async () => undefined,
        saveCachedTotal: async (key, total) => {
          savedTotals.push([key, total]);
        },
      },
    );
    const done = await queue.enqueue(jobSpec({ account: "alice" }, { replies: true }));
    await statusIs(queue, done, "done");
    expect(queue.get(done.id)?.progress?.total).toBe(3);
    expect(savedTotals).toEqual([["x:alice", 3]]);

    // A failed run must not overwrite the cached total with a partial count.
    exitCode = 1;
    const failed = await queue.enqueue(jobSpec({ account: "bob" }, { replies: true }));
    await statusIs(queue, failed, "failed");
    expect(queue.get(failed.id)?.progress?.total).toBe(300);
    expect(savedTotals).toEqual([["x:alice", 3]]);
  });

  it("sweeps leftover .part files and notifies the thumbnail warmer after a normal done run", async () => {
    await put(media, "alice/Image/leftover.jpg.part", "partial");
    const { folderChanges } = await import("@/server/warm-signal");
    const changed: string[] = [];
    const onChanged = (dir: string) => changed.push(dir);
    folderChanges.on("changed", onChanged);
    try {
      const queue = makeQueue(instant());
      const run = await queue.enqueue(spec("alice", { media: "images" }));
      await statusIs(queue, run, "done");
      expect(await readdir(join(media, "alice", "Image"))).toEqual([]);
      expect(changed).toContain(join(media, "alice"));
    } finally {
      folderChanges.off("changed", onChanged);
    }
  });

  it("clears queued runs without stopping active ones, and stopAll stops everything", async () => {
    const proc = controlled();
    const queue = makeQueue(proc.start);
    const images = (account: string) => queue.enqueue(spec(account, { media: "images" }));
    const first = await images("alice");
    await statusIs(queue, first, "running");
    const second = await images("bob");
    const third = await images("carol");

    expect(await queue.clearQueued()).toBe(2);
    expect([first, second, third].map((run) => queue.get(run.id)?.status)).toEqual(["running", "stopped", "stopped"]);
    const fourth = await images("dave");
    expect(await queue.stopAll()).toBe(2);
    await statusIs(queue, first, "stopped");
    expect(queue.get(fourth.id)?.status).toBe("stopped");
  });

  it.each<[string, RunEvent[], string[]]>([
    ["pauses an account that is gone", [], ["gone"]],
    ["keeps updating an account that still listed files", [{ t: "file", kind: "skipped", path: "Image/1_1.jpg" }], []],
  ])("%s", async (_name, events, paused) => {
    const pausedFolders: string[] = [];
    const gone: RunEvent = { t: "log", level: "error", line: "[twitter][error] NotFoundError: Requested user could not be found" };
    const queue = makeQueue(instant({ exitCode: 4 }, [...events, gone]), {
      pauseAccount: async (folder) => {
        pausedFolders.push(folder);
      },
    });
    const run = await queue.enqueue(spec("gone"));
    await statusIs(queue, run, "failed");
    expect(pausedFolders).toEqual(paused);
    expect(queue.get(run.id)?.pausedAccount ?? false).toBe(paused.length > 0);
  });
});

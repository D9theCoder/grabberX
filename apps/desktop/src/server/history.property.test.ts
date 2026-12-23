import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, expect, vi } from "vitest";
import { runStatus } from "@grabberx/shared/testing/arbitraries";
import { fc, holds } from "@grabberx/shared/testing/property";
import { fileSandbox, jobSpec, put, runOf, settingsOf } from "@/test/kit";

/** A busy Windows doesn't let a file go at once. */
const windows = vi.hoisted(() => ({ refusals: new Map<string, number>() }));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  const unlink = (async (file: string) => {
    const left = windows.refusals.get(file.split(/[\\/]/).at(-1)!) ?? 0;
    if (left > 0) {
      windows.refusals.set(file.split(/[\\/]/).at(-1)!, left - 1);
      throw Object.assign(new Error("refused"), { code: "EBUSY" });
    }
    return actual.unlink(file);
  }) as typeof actual.unlink;
  return { ...actual, default: { ...actual, unlink }, unlink };
});

const box = fileSandbox();
let history: typeof import("@/server/history");
let queue: typeof import("@/server/run-queue").runQueue;
let store: typeof import("@/server/store");
let sync: typeof import("@/server/phone-sync");
beforeAll(async () => {
  const realTimeout = globalThis.setTimeout;
  vi.stubGlobal("setTimeout", (go: () => void, ms = 0) => realTimeout(go, ms / 25));
  // Nothing starts by itself: a queue that waits for the disk keeps its runs in line.
  store = await import("@/server/store");
  const queues = await import("@/server/run-queue");
  const lines = new queues.RunQueue({ getSettings: async () => settingsOf({ mediaRoot: box.media, minFreeGB: 1 }), freeGB: async () => 0 });
  vi.spyOn(queues.runQueue, "list").mockImplementation(() => lines.list());
  vi.spyOn(queues.runQueue, "endLost").mockImplementation(() => lines.endLost());
  await Promise.all([lines.whenReady(), queues.runQueue.whenReady()]);
  queue = lines;
  [history, sync] = await Promise.all([import("@/server/history"), import("@/server/phone-sync")]);
});

const runsDir = () => join(box.home, "runs");
/** `refusals`: how often its record can't be deleted at first. Twenty is for longer than anyone waits. */
const record = fc.record({ status: runStatus, refusals: fc.constantFrom(0, 0, 0, 3, 8, 20), sort: fc.constantFrom("run", "run", "run", "damaged", "log only") });

// What stayed: runs only the disk called active, records that were busy (and counted as gone) or unreadable.
holds("clearing History takes out every run but those the queue really has, and says how many it couldn't", [fc.array(record, { maxLength: 12 }), fc.nat(3)], async (records, waiting) => {
  await rm(runsDir(), { recursive: true, force: true });
  windows.refusals.clear();
  const line = [];
  for (let at = 0; at < waiting; at += 1) line.push((await queue.enqueue(jobSpec({ account: `waits${at}` }))).id);
  const over: { id: string; stuck: boolean }[] = [];
  for (const [at, { status, refusals, sort }] of records.entries()) {
    const id = `2026-01-01T00-00-${String(at).padStart(2, "0")}_acct`;
    if (sort === "log only") await put(runsDir(), `${id}.log`, "left behind");
    else if (sort === "damaged") await put(runsDir(), `${id}.json`, "\0\0\0");
    else {
      await store.saveRun(runOf(id, jobSpec(), { status }));
      await store.appendLog(id, "what happened\n");
      windows.refusals.set(`${id}.json`, refusals);
      over.push({ id, stuck: refusals === 20 });
    }
  }

  const cleared = await history.clearHistory();
  const stuck = over.filter((run) => run.stuck).map(({ id }) => id);
  expect(cleared).toEqual({ removed: over.length - stuck.length, kept: stuck.length });
  expect((await history.listRunsLive()).map(({ id }) => id).sort()).toEqual([...line, ...stuck].sort());
  // Nothing is left of the others, and a run that stays has its log.
  const files = (await readdir(runsDir()).catch(() => [])).sort();
  expect(files).toEqual([...line.map((id) => `${id}.json`), ...stuck.flatMap((id) => [`${id}.json`, `${id}.log`])].sort());

  windows.refusals.clear();
  expect((await history.clearHistory()).kept).toBe(0);
  await queue.clearQueued();
  await history.clearHistory();
  expect(await history.listRunsLive()).toEqual([]);
}, { runs: 40, timeout: 60_000 });

const phoneStep = fc.constantFrom("arriving" as const, "clear" as const, "clear" as const, "done" as const, "failed" as const);
let phones = 0;
// A phone says a run is arriving at every sync while one of its files can't be sent, and each time brought it back.
holds("a phone's run that was cleared stays out until the phone has more to tell than that it is still arriving", [fc.array(phoneStep, { minLength: 2, maxLength: 8 })], async (steps) => {
  await rm(runsDir(), { recursive: true, force: true });
  windows.refusals.clear();
  const id = `phone-${++phones}`;
  const send = (status: string) =>
    sync.recordPhoneRun({ id, spec: { ...jobSpec({ account: "alice" }) }, status, counts: { saved: 1, skipped: 0, failed: 0 }, startedAt: "2026-01-01T10:00:00.000Z", endedAt: "2026-01-01T10:05:00.000Z" });
  let shown = false;
  let cleared = false;
  let whole = false;
  for (const step of steps) {
    if (step === "clear") {
      await history.clearHistory();
      cleared ||= shown && !whole;
      if (whole) return;
      shown = false;
    } else {
      expect((await send(step)).status).toBe(200);
      // A run that is there in full isn't sent again.
      whole = step !== "arriving";
      if (whole) cleared = false;
      shown = !cleared;
    }
    expect(await history.listRunsLive()).toHaveLength(shown ? 1 : 0);
    if (whole) {
      await history.clearHistory();
      expect(await history.listRunsLive()).toEqual([]);
      return;
    }
  }
}, { runs: 25 });

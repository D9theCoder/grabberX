import { afterAll, beforeAll, expect, vi } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import type { Run } from "@grabberx/shared/lib/spec";
import { fileSandbox, jobSpec } from "@/test/kit";

/** What a busy Windows does with a file that is replaced: it refuses a few times, and then there is no file for a moment. */
const windows = vi.hoisted(() => ({ refusals: 0, gone: 0 }));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  const rename = (async (from: string, to: string) => {
    if (windows.refusals > 0) {
      windows.refusals -= 1;
      throw Object.assign(new Error("refused"), { code: "EPERM" });
    }
    if (windows.gone > 0) {
      await actual.rm(to, { force: true });
      await new Promise((resolve) => setTimeout(resolve, windows.gone * PACE));
    }
    await actual.rename(from, to);
  }) as typeof actual.rename;
  return { ...actual, default: { ...actual, rename }, rename };
});

const box = fileSandbox();
const PACE = 25;
const realTimeout = globalThis.setTimeout;
let store: typeof import("@/server/store");
beforeAll(async () => {
  store = await import("@/server/store");
  vi.stubGlobal("setTimeout", (go: () => void, ms = 0) => realTimeout(go, ms / PACE));
});
afterAll(() => vi.unstubAllGlobals());

const id = "20260101-000000_someone";
const runWith = (saved: number) => ({ id, spec: jobSpec({ account: "someone" }), steps: [], status: "running", stepIndex: 0, counts: { saved, skipped: 0, failed: 0 } }) as unknown as Run;
const kept = {
  "a run's record": { save: (value: number) => store.saveRun(runWith(value)), read: async () => (await store.getRun(id))?.counts.saved },
  "the settings": { save: (value: number) => store.saveSettings({ mediaRoot: box.media, historyRetention: value }), read: async () => (await store.getSettings()).historyRetention },
};

/** Ten refusals are 1.4 seconds; Windows was seen to refuse for almost one. */
const write = fc.record({ refusals: fc.nat(10), gone: fc.nat(12) });

holds("what was saved is what is read, however busy Windows is while a file is replaced", [fc.constantFrom<keyof typeof kept>("a run's record", "the settings"), fc.array(write, { minLength: 1, maxLength: 5 })], async (what, writes) => {
  const { save, read } = kept[what as keyof typeof kept];
  Object.assign(windows, { refusals: 0, gone: 0 });
  // History keeps ten runs at least.
  let written = 10;
  await save(written);
  let writing = true;
  const seen: string[] = [];
  const reader = (async () => {
    while (writing) {
      const least = written;
      const got = await read();
      if (got === undefined || got < least || got > written + 1) seen.push(`read ${got} after ${least} was saved`);
    }
  })();
  for (const step of writes) {
    Object.assign(windows, step);
    await save(written + 1);
    written += 1;
  }
  writing = false;
  await reader;
  expect(seen).toEqual([]);
  expect(await read()).toBe(written);
}, { runs: 25, examples: [["a run's record", [{ refusals: 6, gone: 0 }]], ["a run's record", [{ refusals: 0, gone: 12 }]], ["the settings", [{ refusals: 6, gone: 0 }]], ["the settings", [{ refusals: 0, gone: 12 }]]] });

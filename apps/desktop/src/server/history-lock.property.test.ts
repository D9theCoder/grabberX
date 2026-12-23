import type { Server } from "node:net";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, expect, vi } from "vitest";
import { runStatus } from "@grabberx/shared/testing/arbitraries";
import { fc, holds } from "@grabberx/shared/testing/property";
import { fileSandbox, jobSpec, runOf } from "@/test/kit";

const reads = vi.hoisted(() => ({ runs: 0 }));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  const readdir = ((...args: Parameters<typeof actual.readdir>) => {
    if (/[\\/]runs$/.test(String(args[0]))) reads.runs += 1;
    return actual.readdir(...args);
  }) as typeof actual.readdir;
  return { ...actual, default: { ...actual, readdir }, readdir };
});

const box = fileSandbox();
let store: typeof import("@/server/store");
let history: typeof import("@/server/history");
let other: Server;
beforeAll(async () => {
  store = await import("@/server/store");
  // As a second server or a build does, before this one's queue asks for it.
  other = (await store.holdLock(store.queueLockAddress(box.home))) as Server;
  history = await import("@/server/history");
});
afterAll(() => new Promise((resolve) => other.close(resolve)));

holds("runs another process works on stay in History as it saved them, and are read once", [fc.array(runStatus, { minLength: 1, maxLength: 8 })], async (statuses) => {
  await rm(join(box.home, "runs"), { recursive: true, force: true });
  const saved = statuses.map((status, at) => runOf(`2026-01-01T00-00-${String(at).padStart(2, "0")}_acct`, jobSpec(), { status }));
  for (const run of saved) await store.saveRun(run);
  reads.runs = 0;
  const shown = await history.listRunsLive();
  expect(reads.runs).toBe(1);
  expect(new Map(shown.map(({ id, status }) => [id, status]))).toEqual(new Map(saved.map(({ id, status }) => [id, status])));
}, { runs: 25 });

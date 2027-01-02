import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StreamEvent } from "@grabberx/shared/lib/spec";
import { jobSpec, runOf } from "@/test/kit";

const queue = vi.hoisted(() => ({ listeners: new Set<(event: unknown) => void>() }));
vi.mock("@/server/run-queue", () => ({
  isTerminalStatus: (status: string) => status === "done",
  runQueue: {
    snapshot: (id: string) => ({ run: runOf(id, jobSpec(), { status: "running" }), events: [] }),
    subscribe: (_id: string, listener: (event: unknown) => void) => {
      queue.listeners.add(listener);
      return () => void queue.listeners.delete(listener);
    },
  },
}));

const { GET } = await import("@/app/api/runs/[id]/events/route");
const open = (signal?: AbortSignal) => GET(new Request("http://127.0.0.1/", { signal }), { params: Promise.resolve({ id: "2026-01-01T00-00-00_a" }) } as never);
const tell = (event: StreamEvent) => [...queue.listeners].forEach((listener) => listener(event));
/** Nothing that goes on for a page that isn't there. */
const isOver = () => expect([queue.listeners.size, vi.getTimerCount()]).toEqual([0, 0]);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("a page that is gone costs nothing more, whoever notices first", async () => {
  const left = new AbortController();
  await open(left.signal);
  expect([queue.listeners.size, vi.getTimerCount()]).toEqual([1, 1]);
  left.abort();
  isOver();

  await (await open()).body!.cancel();
  isOver();

  // Nobody says it, and the next thing written fails.
  await open();
  vi.spyOn(TextEncoder.prototype, "encode").mockImplementationOnce(() => {
    throw new Error("closed");
  });
  tell({ t: "status", status: "running", stepIndex: 0 });
  isOver();

  vi.spyOn(TextEncoder.prototype, "encode").mockImplementationOnce(() => {
    throw new Error("closed");
  });
  await open();
  isOver();

  await open(AbortSignal.abort());
  isOver();
});

it("ends with the run", async () => {
  const response = await open();
  tell({ t: "status", status: "done", stepIndex: 0 });
  isOver();
  expect(await response.text()).toContain('"status":"done"');
});

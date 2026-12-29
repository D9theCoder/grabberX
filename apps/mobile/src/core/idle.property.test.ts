import { afterEach, beforeEach, expect, vi } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { whenIdle } from "./idle";

const waiting = new Map<object, () => void>();

beforeEach(() => {
  vi.useFakeTimers();
  waiting.clear();
  // As React Native has it: a handle is an object, and anything else crashes the app.
  vi.stubGlobal("requestIdleCallback", (run: () => void) => {
    const handle = {};
    waiting.set(handle, run);
    return handle;
  });
  vi.stubGlobal("cancelIdleCallback", (handle: unknown) => {
    if (typeof handle !== "object" || handle === null) throw new Error(`Value is a ${typeof handle}, expected an Object`);
    waiting.delete(handle);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

holds(
  "work for a quiet moment can be called off at any time, and is then never done",
  [fc.integer({ min: 0, max: 5000 }), fc.integer({ min: 0, max: 6000 }), fc.boolean()],
  (ms, after, quiet) => {
    waiting.clear();
    let done = 0;
    const stop = whenIdle(ms, () => done++);
    const rest = () => {
      for (const [handle, run] of [...waiting]) {
        waiting.delete(handle);
        run();
      }
    };
    vi.advanceTimersByTime(after);
    if (quiet) rest();
    const before = done;
    expect(before).toBe(quiet && after >= ms ? 1 : 0);
    expect(stop).not.toThrow();
    vi.advanceTimersByTime(10_000);
    rest();
    expect(done).toBe(before);
  },
);

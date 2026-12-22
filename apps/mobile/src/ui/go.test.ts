import { afterEach, beforeEach, expect, it, vi } from "vitest";

const push = vi.fn();
vi.mock("expo-router", () => ({ router: { push } }));
const { mayOpen, openScreen } = await import("./go");

// The guard remembers the last press, so each test starts later than the one before it.
let start = Date.now();
beforeEach(() => {
  vi.useFakeTimers({ now: (start += 10_000) });
});
afterEach(() => {
  vi.useRealTimers();
  push.mockClear();
});

it("opens one screen for a double tap, and for two things tapped at once", () => {
  openScreen("/settings");
  vi.advanceTimersByTime(180);
  openScreen("/settings");
  openScreen("/updates");
  expect(push.mock.calls).toEqual([["/settings"]]);
});

it("opens the next screen once the first one is there", () => {
  openScreen("/settings");
  vi.advanceTimersByTime(600);
  openScreen("/storage-kept");
  expect(push).toHaveBeenCalledTimes(2);
});

it("tells a caller that has more to do than push", () => {
  expect(mayOpen()).toBe(true);
  expect(mayOpen()).toBe(false);
});

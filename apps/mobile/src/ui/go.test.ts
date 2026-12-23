import { expect, it, vi } from "vitest";

const push = vi.fn();
vi.mock("expo-router", () => ({ router: { push } }));
const { openScreen } = await import("./go");

it("opens one screen for a double tap, and for two things tapped at once", () => {
  vi.useFakeTimers();
  openScreen("/settings");
  vi.advanceTimersByTime(180);
  openScreen("/settings");
  openScreen("/updates");
  expect(push.mock.calls).toEqual([["/settings"]]);
  vi.useRealTimers();
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";

const native = vi.hoisted(() => vi.fn((_feel: string) => true));
vi.mock("expo-haptics", () => ({ selectionAsync: vi.fn(async () => {}), notificationAsync: vi.fn(async () => {}), NotificationFeedbackType: { Success: "success", Error: "error" } }));
vi.mock("../../modules/system", () => ({ nativeHaptic: native }));
vi.mock("./storage", () => ({ readDocNow: (_name: string, parse: (text: string | null) => unknown) => parse(null), writeDocNow: vi.fn() }));

const { parseHaptics, setHaptics, triggerHaptic } = await import("./haptics");

beforeEach(() => native.mockClear());

describe("haptics", () => {
  holds("are on unless they were turned off, whatever the file holds", [fc.oneof(fc.string(), fc.json(), fc.constant(null), fc.constant('{"on":false}'))], (text) => {
    let saved: unknown;
    try {
      saved = JSON.parse(text ?? "{}");
    } catch {}
    return parseHaptics(text).on === !(typeof saved === "object" && saved !== null && (saved as { on?: unknown }).on === false);
  });

  it("feel different for each meaning, and say nothing while off", () => {
    for (const meaning of ["tick", "done", "stop"] as const) triggerHaptic(meaning);
    expect(new Set(native.mock.calls.map(([feel]) => feel)).size).toBe(3);
    setHaptics({ on: false });
    triggerHaptic("stop");
    expect(native).toHaveBeenCalledTimes(3);
  });
});

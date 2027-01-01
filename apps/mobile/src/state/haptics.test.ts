import { beforeEach, describe, expect, it, vi } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";

const native = vi.hoisted(() => vi.fn((_feel: string) => true));
vi.mock("expo-haptics", () => ({ selectionAsync: vi.fn(async () => {}), notificationAsync: vi.fn(async () => {}), impactAsync: vi.fn(async () => {}), ImpactFeedbackStyle: { Soft: "soft", Medium: "medium", Heavy: "heavy" }, NotificationFeedbackType: { Success: "success", Error: "error" } }));
vi.mock("../../modules/system", () => ({ nativeHaptic: native }));
vi.mock("./storage", () => ({ readDocNow: (_name: string, parse: (text: string | null) => unknown) => parse(null), writeDocNow: vi.fn() }));

const { feelOf, HAPTIC_FEELS, parseHaptics, setHaptics, triggerHaptic } = await import("./haptics");

beforeEach(() => native.mockClear());

describe("haptics", () => {
  holds("are on unless they were turned off, whatever the file holds", [fc.oneof(fc.string(), fc.json(), fc.constant(null), fc.constant('{"on":false}'))], (text) => {
    let saved: unknown;
    try {
      saved = JSON.parse(text ?? "{}");
    } catch {}
    return parseHaptics(text).on === !(typeof saved === "object" && saved !== null && (saved as { on?: unknown }).on === false);
  });

  const feels = HAPTIC_FEELS.map((feel) => feel.value);
  const strength = (feel: string) => feels.findIndex((each) => each === feel);

  holds("keep a strength that was chosen, and are Light for anything else", [fc.oneof(fc.constantFrom(...feels), fc.jsonValue())], (feel) => {
    const known = feels.find((each) => each === feel);
    return parseHaptics(JSON.stringify({ feel })).feel === (known ?? "light");
  });

  holds("tick as strong as chosen, and never weaker for what weighs more", [fc.constantFrom(...feels)], (chosen) => {
    const [tick, done, stop] = [feelOf("tick", chosen), feelOf("done", chosen), feelOf("stop", chosen)].map(strength) as [number, number, number];
    return tick === strength(chosen) && done >= tick && stop >= done;
  });

  it("follow a strength from the moment it is chosen", () => {
    for (const feel of feels) {
      setHaptics({ feel });
      triggerHaptic();
    }
    expect(native.mock.calls.map(([feel]) => feel)).toEqual(feels);
    setHaptics({ feel: "light" });
  });

  it("feel different for each meaning, and say nothing while off", () => {
    for (const meaning of ["tick", "done", "stop"] as const) triggerHaptic(meaning);
    expect(new Set(native.mock.calls.map(([feel]) => feel)).size).toBe(3);
    setHaptics({ on: false });
    triggerHaptic("stop");
    expect(native).toHaveBeenCalledTimes(3);
  });
});

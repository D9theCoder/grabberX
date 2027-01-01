/** Tactile feedback settings and trigger for the phone app. */
import * as Haptics from "expo-haptics";
import { useSyncExternalStore } from "react";
import { nativeHaptic } from "../../modules/system";
import { readDocNow, writeDocNow } from "./storage";

/** What a vibration can say: something was chosen or passed, something is done, or no. */
export type HapticMeaning = "tick" | "done" | "stop";

export type HapticFeel = "soft" | "light" | "medium" | "firm";

export interface HapticSettings {
  on: boolean;
  /** How strong a tick is. What weighs more is felt stronger (`feelOf`). */
  feel: HapticFeel;
}

/** From the weakest to the strongest. */
export const HAPTIC_FEELS: ReadonlyArray<{ value: HapticFeel; label: string }> = [
  { value: "soft", label: "Soft" },
  { value: "light", label: "Light" },
  { value: "medium", label: "Medium" },
  { value: "firm", label: "Firm" },
];

const WEIGHT: Record<HapticMeaning, number> = { tick: 0, done: 1, stop: 2 };

/** What a meaning feels like at the chosen strength: done is a step stronger than a tick and stop two, up to Firm. */
export function feelOf(meaning: HapticMeaning, chosen: HapticFeel): HapticFeel {
  const at = HAPTIC_FEELS.findIndex((feel) => feel.value === chosen) + WEIGHT[meaning];
  return HAPTIC_FEELS[Math.min(at, HAPTIC_FEELS.length - 1)]!.value;
}

export function parseHaptics(text: string | null): HapticSettings {
  try {
    const value = JSON.parse(text ?? "{}") as Partial<HapticSettings>;
    return { on: value.on !== false, feel: HAPTIC_FEELS.find((feel) => feel.value === value.feel)?.value ?? "light" };
  } catch {
    return { on: true, feel: "light" };
  }
}

const loadHaptics = (): HapticSettings => readDocNow("haptics.json", parseHaptics);
const saveHaptics = (settings: HapticSettings) => writeDocNow("haptics.json", JSON.stringify(settings));

let current: HapticSettings | null = null;
const listeners = new Set<() => void>();

function read(): HapticSettings {
  return (current ??= loadHaptics());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useHaptics = () => useSyncExternalStore(subscribe, read);

export function setHaptics(change: Partial<HapticSettings>): void {
  current = { ...read(), ...change };
  saveHaptics(current);
  for (const listener of listeners) listener();
}

// A tick where the app's own vibrations are missing.
const TICK = { soft: Haptics.ImpactFeedbackStyle.Soft, medium: Haptics.ImpactFeedbackStyle.Medium, firm: Haptics.ImpactFeedbackStyle.Heavy };

/** Says one thing once, when it is certain, or nothing when haptics are off. */
export function triggerHaptic(meaning: HapticMeaning = "tick"): void {
  const { on, feel: chosen } = read();
  if (!on) return;
  const feel = feelOf(meaning, chosen);
  if (nativeHaptic(feel)) return;
  const pulse =
    meaning === "done"
      ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      : meaning === "stop"
        ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
        : feel === "light"
          ? Haptics.selectionAsync()
          : Haptics.impactAsync(TICK[feel]);
  void pulse.catch(() => {});
}

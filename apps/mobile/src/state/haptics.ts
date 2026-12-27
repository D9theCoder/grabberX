/** Tactile feedback settings and trigger for the phone app. */
import * as Haptics from "expo-haptics";
import { useSyncExternalStore } from "react";
import { nativeHaptic } from "../../modules/system";
import { readDocNow, writeDocNow } from "./storage";

export type HapticFeel = "soft" | "light" | "medium" | "firm";

export interface HapticSettings {
  on: boolean;
  feel: HapticFeel;
}

export const HAPTIC_FEELS: ReadonlyArray<{ value: HapticFeel; label: string }> = [
  { value: "soft", label: "Soft" },
  { value: "light", label: "Light" },
  { value: "medium", label: "Medium" },
  { value: "firm", label: "Firm" },
];

const FEELS = new Set<HapticFeel>(["soft", "light", "medium", "firm"]);

export function parseHaptics(text: string | null): HapticSettings {
  try {
    const value = JSON.parse(text ?? "{}") as Partial<HapticSettings>;
    return {
      on: value.on !== false,
      feel: typeof value.feel === "string" && FEELS.has(value.feel as HapticFeel) ? (value.feel as HapticFeel) : "light",
    };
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

/** Fires a haptic pulse matching the user's chosen strength, or does nothing when haptics are off. */
export function triggerHaptic(feelOverride?: HapticFeel): void {
  const settings = read();
  if (!feelOverride && !settings.on) return;
  const feel = feelOverride ?? settings.feel;
  if (nativeHaptic(feel)) return;
  const pulse =
    feel === "soft"
      ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft)
      : feel === "medium"
        ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
        : feel === "firm"
          ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy)
          : Haptics.selectionAsync();
  void pulse.catch(() => {});
}

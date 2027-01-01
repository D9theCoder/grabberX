/** Tactile feedback settings and trigger for the phone app. */
import * as Haptics from "expo-haptics";
import { useSyncExternalStore } from "react";
import { nativeHaptic } from "../../modules/system";
import { readDocNow, writeDocNow } from "./storage";

/** What a vibration can say: something was chosen or passed, something is done, or no. */
export type HapticMeaning = "tick" | "done" | "stop";

export interface HapticSettings {
  on: boolean;
}

const FEEL: Record<HapticMeaning, string> = { tick: "light", done: "medium", stop: "firm" };

export function parseHaptics(text: string | null): HapticSettings {
  try {
    return { on: (JSON.parse(text ?? "{}") as Partial<HapticSettings>).on !== false };
  } catch {
    return { on: true };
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

/** Says one thing once, when it is certain, or nothing when haptics are off. */
export function triggerHaptic(meaning: HapticMeaning = "tick"): void {
  if (!read().on) return;
  const feel = FEEL[meaning];
  if (nativeHaptic(feel)) return;
  const pulse =
    meaning === "done"
      ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      : meaning === "stop"
        ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
        : Haptics.selectionAsync();
  void pulse.catch(() => {});
}

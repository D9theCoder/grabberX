/** Whether the phone has internet, as Android sees it. Null in a build whose native code can't tell. */
import { useSyncExternalStore } from "react";
import { isOnline, onOnline } from "../../modules/system";

/** Moving from Wi-Fi to mobile data leaves a moment without either, which isn't being offline. */
const LOST_AFTER_MS = 1500;

let now = isOnline();
let settled = now;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function settle(next: boolean | null) {
  if (next === settled) return;
  settled = next;
  for (const listener of [...listeners]) listener();
}

onOnline((online) => {
  now = online;
  clearTimeout(timer);
  if (online) settle(true);
  else timer = setTimeout(() => settle(false), LOST_AFTER_MS);
});

/** At once, without waiting for a short gap to close: for whether to start a request at all. */
export const onlineNow = (): boolean | null => now;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useOnline = (): boolean | null => useSyncExternalStore(subscribe, () => settled);

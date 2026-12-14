import { useSyncExternalStore } from "react";
import { onSharedText, takeSharedText } from "../../modules/system";

/** What another app shared with grabberX that the Download form hasn't taken yet. It waits while the phone pairs. */
let pending: string | null = null;
const listeners = new Set<() => void>();

function set(next: string | null): void {
  pending = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Takes what the app was started with, and listens for shares while it runs. Returns what stops listening. */
export function watchShares(): () => void {
  const first = takeSharedText();
  if (first !== null) set(first);
  return onSharedText(set);
}

export function shareTaken(): void {
  set(null);
}

export function useShare(): string | null {
  return useSyncExternalStore(subscribe, () => pending);
}

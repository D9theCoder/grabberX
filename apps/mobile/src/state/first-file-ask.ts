/**
 * Updates started with "Ask me after the first file". `FirstFileWatch` follows these runs, on the PC or on this
 * phone, and once the first file is saved asks: stop there, or keep going. Kept in memory: an ask doesn't outlive
 * the app, which is also what a run on this phone needs to keep going.
 */
import { useSyncExternalStore } from "react";

export interface FirstFileAsk {
  runId: string;
  folder: string;
  /** Run on this phone rather than the PC. */
  here: boolean;
  at: number;
}

/** A run that was just queued can be missing from the first read after it; give it this long to show up. */
export const SHOW_UP_MS = 30_000;

let asks: readonly FirstFileAsk[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useFirstFileAsks = () => useSyncExternalStore(subscribe, () => asks);

export function addFirstFileAsk(runId: string, folder: string, here: boolean, now = Date.now()) {
  asks = [...asks.filter((ask) => ask.runId !== runId), { runId, folder, here, at: now }];
  emit();
}

export function dropFirstFileAsks(runIds: readonly string[]) {
  if (runIds.length === 0) return;
  const gone = new Set(runIds);
  const next = asks.filter((ask) => !gone.has(ask.runId));
  if (next.length === asks.length) return;
  asks = next;
  emit();
}

/** What a run looks like to the watch, from the PC's list or the phone's own jobs. */
export interface WatchedRun {
  id: string;
  status: string;
  saved: number;
}

/**
 * The ask that is due (its run is running and saved a file), and the asks to drop: their run ended, or never
 * showed up. A run that ended before the watch saw its first file is dropped without asking.
 */
export function firstFileDue(pending: readonly FirstFileAsk[], runs: readonly WatchedRun[], now: number): { due: FirstFileAsk | null; gone: string[] } {
  const byId = new Map(runs.map((run) => [run.id, run]));
  const gone: string[] = [];
  let due: FirstFileAsk | null = null;
  for (const ask of pending) {
    const run = byId.get(ask.runId);
    const live = run && (run.status === "queued" || run.status === "running");
    if (!live) {
      if (run || now - ask.at > SHOW_UP_MS) gone.push(ask.runId);
      continue;
    }
    if (!due && run.status === "running" && run.saved > 0) due = ask;
  }
  return { due, gone };
}

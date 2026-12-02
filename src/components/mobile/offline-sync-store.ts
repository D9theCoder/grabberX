"use client";

import { BACKGROUND_DONE_MESSAGE, stopBackgroundDownload } from "@/lib/offline-background";
import { wipeOfflineStorage } from "@/lib/offline-db";
import { createBrowserEnv, INITIAL_SNAPSHOT, OfflineSyncEngine } from "@/lib/offline-sync";
import type { OfflineSyncSnapshot } from "@/lib/offline-sync";

export interface OfflineSyncState extends OfflineSyncSnapshot {
  /** A one-off message, such as the result of clearing what is saved. */
  note: string | null;
}

const PAUSED_KEY = "gather-m-offline-paused";

const IDLE: OfflineSyncState = { ...INITIAL_SNAPSHOT, note: null };

// Module state, not component state: moving between screens must not stop the sync.
let state = IDLE;
let engine: OfflineSyncEngine | null = null;
const listeners = new Set<() => void>();

function publish(patch: Partial<OfflineSyncState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export function subscribeOfflineSync(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function offlineSyncState(): OfflineSyncState {
  return state;
}

export function serverOfflineSyncState(): OfflineSyncState {
  return IDLE;
}

export function setOfflineSyncNote(note: string | null): void {
  publish({ note });
}

function readPaused(): boolean {
  try {
    return window.localStorage.getItem(PAUSED_KEY) === "1";
  } catch {
    return false;
  }
}

function writePaused(paused: boolean): void {
  try {
    if (paused) window.localStorage.setItem(PAUSED_KEY, "1");
    else window.localStorage.removeItem(PAUSED_KEY);
  } catch {
    // The choice then only lasts until the page is closed.
  }
}

function wireBrowserEvents(current: OfflineSyncEngine): void {
  window.addEventListener("online", () => current.nudge());
  window.addEventListener("offline", () => current.nudge());
  window.addEventListener("pageshow", () => current.nudge());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void current.handOff();
    else current.nudge();
  });
  const container = navigator.serviceWorker;
  if (container) {
    container.addEventListener("message", (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type === BACKGROUND_DONE_MESSAGE) current.backgroundFinished();
    });
    container.startMessages();
  }
}

/** Starts the sync if it is not running. Safe to call from any screen, any number of times. */
export function startOfflineSync(): void {
  if (typeof window === "undefined") return;
  if (!engine) {
    const created = new OfflineSyncEngine(createBrowserEnv(), (snapshot) => publish(snapshot));
    engine = created;
    wireBrowserEvents(created);
    if (readPaused()) created.pause();
  }
  engine.start();
}

export function pauseOfflineSync(): void {
  writePaused(true);
  engine?.pause();
}

export function resumeOfflineSync(): void {
  writePaused(false);
  publish({ note: null });
  startOfflineSync();
  engine?.resume();
}

/** "Sync now": look at the PC straight away instead of at the next scheduled time. */
export function nudgeOfflineSync(): void {
  engine?.nudge();
}

/** Resolves once the sync has stopped writing, so stored data can be removed safely. */
export async function stopOfflineSync(): Promise<void> {
  await engine?.stop();
  await stopBackgroundDownload();
}

/** Removes everything saved on this phone and leaves the sync paused, so it does not refill at once. */
export async function clearOfflineData(): Promise<void> {
  await stopOfflineSync();
  await wipeOfflineStorage();
  writePaused(true);
  if (engine) {
    engine.reset();
    engine.pause();
    engine.start();
  }
  publish({ note: "Offline data cleared. Resume to save the library again." });
}

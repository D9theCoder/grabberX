"use client";

import { formatBytes, formatCount } from "@/lib/format";
import { backgroundDownloadActive, stopBackgroundDownload } from "@/lib/offline-background";
import { runOfflineSync } from "@/lib/offline-sync";
import type { SyncOutcome, SyncProgress } from "@/lib/offline-sync";

export interface OfflineSyncState {
  syncing: boolean;
  progress: SyncProgress | null;
  note: string | null;
  disabledOnPc: boolean;
  /** Copies Android is downloading in the background. */
  background: number;
  /** Counts finished syncs, so a screen knows when to re-read what the phone has stored. */
  finished: number;
}

const IDLE: OfflineSyncState = { syncing: false, progress: null, note: null, disabledOnPc: false, background: 0, finished: 0 };

// Module state, not component state: opening an account unmounts the library screen, and that must not stop a sync.
let state = IDLE;
let controller: AbortController | null = null;
let running: Promise<void> | null = null;
const listeners = new Set<() => void>();

function update(patch: Partial<OfflineSyncState>): void {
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

export function setOfflineSyncNote(note: string): void {
  update({ note });
}

function pendingNotes(result: Extract<SyncOutcome, { status: "done" }>): string[] {
  const notes: string[] = [];
  if (result.filesInBackground > 0) {
    notes.push(`Saving ${formatCount(result.filesInBackground)} more in the background. You can close grabberX.`);
  }
  if (result.filesPending > 0) {
    const why =
      result.preparePaused === "battery"
        ? ", which is paused on battery"
        : result.preparePaused === "download"
          ? ", which is paused while a download runs"
          : "";
    notes.push(`${formatCount(result.filesPending)} still to be made on the PC${why}.`);
  }
  if (result.filesFailed > 0) {
    notes.push(`${formatCount(result.filesFailed)} ${result.filesFailed === 1 ? "file" : "files"} can't be converted.`);
  }
  return notes;
}

function noteFor(result: SyncOutcome, automatic: boolean): Partial<OfflineSyncState> {
  switch (result.status) {
    case "done": {
      const background = result.filesInBackground;
      if (automatic) return { disabledOnPc: false, background };
      const saved =
        result.total === 0
          ? "Synced · no files match your PC offline settings."
          : result.filesTotal > 0
            ? `Saved ${formatCount(result.filesCached)} of ${formatCount(result.filesTotal)} offline copies (${formatBytes(result.filesBytes)}).`
            : `Synced ${formatCount(result.cached)} of ${formatCount(result.total)} thumbnails.`;
      return { disabledOnPc: false, background, note: [saved, ...pendingNotes(result)].join(" ") };
    }
    case "disabled":
      return automatic
        ? { disabledOnPc: true }
        : { disabledOnPc: true, note: "Offline browsing is turned off in PC Settings → Offline on phone." };
    case "revoked":
      return { background: 0, note: "This phone was removed from grabberX. Offline data was cleared." };
    case "paused":
      return {
        note:
          result.reason === "battery"
            ? "Paused while your PC is on battery. Plug it in, then tap Sync to resume."
            : "Paused while a download runs on the PC. Tap Sync to resume.",
      };
    case "aborted":
      return { note: "Sync paused. Tap Sync for offline to resume." };
    case "error":
      return automatic ? {} : { note: result.message };
  }
}

export function startOfflineSync(automatic = false): void {
  if (running) return;
  controller = new AbortController();
  update({ syncing: true, progress: null, ...(automatic ? {} : { note: null }) });
  running = runOfflineSync({ signal: controller.signal, onProgress: (progress) => update({ progress }) })
    .then((result) => update(noteFor(result, automatic)))
    .catch((error: unknown) => {
      console.error("grabberX: the offline sync failed.", error);
      if (!automatic) update({ note: "The sync stopped. Tap Sync for offline to try again." });
    })
    .finally(() => {
      running = null;
      controller = null;
      update({ syncing: false, progress: null, finished: state.finished + 1 });
    });
}

/** Resolves once the running sync has written its last record, so stored data can be removed safely. */
export async function stopOfflineSync(): Promise<void> {
  controller?.abort();
  await running;
  await stopBackgroundDownload();
  if (state.background > 0) update({ background: 0, note: "Sync paused. Tap Sync for offline to resume." });
}

/** Picks up a background download that was started before this page was opened. */
export async function checkBackgroundDownload(expected: number): Promise<void> {
  if (await backgroundDownloadActive()) update({ background: Math.max(1, expected) });
}

export function backgroundDownloadFinished(ok: boolean): void {
  update({ background: 0, finished: state.finished + 1 });
  // Counts what arrived and hands over the next batch. After a failure it waits, so it cannot loop.
  if (ok) startOfflineSync(true);
  else update({ note: "Some copies didn't download. Tap Sync for offline to get them." });
}

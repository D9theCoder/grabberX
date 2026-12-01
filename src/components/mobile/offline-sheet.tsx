"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ForgetButton } from "@/components/mobile/forget-button";
import {
  backgroundDownloadFinished,
  checkBackgroundDownload,
  offlineSyncState,
  serverOfflineSyncState,
  setOfflineSyncNote,
  startOfflineSync,
  stopOfflineSync,
  subscribeOfflineSync,
} from "@/components/mobile/offline-sync-store";
import { useBackLayer } from "@/components/mobile/phone/use-back-layer";
import { Button } from "@/components/ui/button";
import { useNow } from "@/components/use-now";
import { formatBytes, formatCount, formatRelative } from "@/lib/format";
import { BACKGROUND_DONE_MESSAGE } from "@/lib/offline-background";
import { getOfflineDb, wipeOfflineStorage } from "@/lib/offline-db";
import type { OfflineSyncMeta } from "@/lib/offline-db";
import { AUTO_SYNC_THROTTLE_MS, getStorageUsage, PENDING_RESYNC_MS, shouldAutoSync } from "@/lib/offline-sync";
import type { StorageUsage } from "@/lib/offline-sync";

function useSyncState() {
  return useSyncExternalStore(subscribeOfflineSync, offlineSyncState, serverOfflineSyncState);
}

/** Syncs on opening the library, whether or not the offline sheet is ever opened. */
export function useOfflineAutoSync(): void {
  const triedRef = useRef(false);

  useEffect(() => {
    if (triedRef.current) return;
    triedRef.current = true;
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    void getOfflineDb()
      .getMeta()
      .catch(() => null)
      .then((stored) => {
        void checkBackgroundDownload(stored?.fileBackground ?? 0);
        const waiting = Boolean(stored?.filePending || stored?.fileBackground);
        if (shouldAutoSync(Date.now(), waiting ? PENDING_RESYNC_MS : AUTO_SYNC_THROTTLE_MS)) {
          startOfflineSync(true);
        }
      });
  }, []);

  useEffect(() => {
    const container = typeof navigator === "undefined" ? undefined : navigator.serviceWorker;
    if (!container) return;
    const onMessage = (event: MessageEvent<{ type?: string; ok?: boolean }>) => {
      if (event.data?.type === BACKGROUND_DONE_MESSAGE) backgroundDownloadFinished(event.data.ok === true);
    };
    container.addEventListener("message", onMessage);
    container.startMessages();
    return () => container.removeEventListener("message", onMessage);
  }, []);
}

export function OfflineSheet({ now: initialNow, onClose }: { now: number; onClose: () => void }) {
  const now = useNow(true, 30_000) || initialNow;
  const [meta, setMeta] = useState<OfflineSyncMeta | null>(null);
  const [storage, setStorage] = useState<StorageUsage | null>(null);
  const [clearing, setClearing] = useState(false);
  const { syncing, progress, note, disabledOnPc, background, finished } = useSyncState();
  useBackLayer(true, onClose);

  const refresh = useCallback(async () => {
    const [storedMeta, usage] = await Promise.all([
      getOfflineDb()
        .getMeta()
        .catch(() => null),
      getStorageUsage(),
    ]);
    setMeta(storedMeta);
    setStorage(usage);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, finished]);

  async function clear() {
    if (clearing || syncing) return;
    setClearing(true);
    try {
      // Also drops a background download, so the sheet stops saying one is running.
      await stopOfflineSync();
      await wipeOfflineStorage();
      setMeta(null);
      setOfflineSyncNote("Offline data cleared from this phone.");
      await refresh();
    } finally {
      setClearing(false);
    }
  }

  const stored = meta && meta.lastSyncedAt > 0 && meta.enabled ? meta : null;
  const bar =
    syncing && progress?.phase === "thumbs" && progress.total > 0
      ? { label: "Saving thumbnails", done: progress.done, total: progress.total }
      : syncing && progress?.phase === "files" && progress.filesTotal > 0
        ? { label: "Saving copies", done: progress.filesCached, total: progress.filesTotal }
        : null;
  const percent = bar ? Math.min(100, Math.round((bar.done / bar.total) * 100)) : 0;

  return (
    <>
      <button type="button" aria-label="Close" onClick={onClose} className="fixed inset-0 z-40 cursor-default bg-stage/45" />
      <div
        role="dialog"
        aria-label="Offline on this phone"
        className="fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col gap-3.5 overflow-y-auto rounded-t-lg border-t border-line-strong bg-surface px-4 pt-2 pb-[max(1.5rem,env(safe-area-inset-bottom))]"
      >
        <span aria-hidden="true" className="h-1 w-9 flex-none self-center rounded-full bg-line-strong" />
        <div className="flex items-center justify-between">
          <h2 className="m-0 text-title">Offline on this phone</h2>
          <button type="button" onClick={onClose} className="min-h-11 pl-3 text-body font-semibold">
            Done
          </button>
        </div>

        <div className="flex flex-col gap-1.5" role="status" aria-live="polite">
          {syncing ? (
            <>
              <span className="tabular-nums">
                {bar
                  ? `${bar.label}, ${formatCount(bar.done)} of ${formatCount(bar.total)}`
                  : progress?.phase === "pruning"
                    ? "Updating what is saved…"
                    : "Checking the library…"}
              </span>
              {bar ? (
                <span
                  role="progressbar"
                  aria-label="Offline sync progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                  className="block h-1.5 overflow-hidden rounded-sm bg-sunken"
                >
                  <span className="block h-full bg-ink" style={{ width: `${percent}%` }} />
                </span>
              ) : null}
              <span className="text-small text-ink-2">You can keep browsing while this runs.</span>
            </>
          ) : background > 0 ? (
            <span>Downloading in the background. You can close grabberX.</span>
          ) : stored ? null : (
            <span className="text-ink-2">
              {disabledOnPc
                ? "Turned off in PC Settings → Offline on phone."
                : "Save thumbnails and offline copies to browse while the PC is off."}
            </span>
          )}
          {note ? <span className="text-small text-ink-2">{note}</span> : null}
        </div>

        {stored ? (
          <div className="flex flex-col text-small text-ink-2 tabular-nums">
            <span>
              {formatCount(stored.thumbCount)} of {formatCount(stored.totalFiles)} thumbnails, synced{" "}
              {formatRelative(new Date(stored.lastSyncedAt).toISOString(), new Date(now))}
            </span>
            {stored.fileTotal ? (
              <span>
                Offline copies: {formatCount(stored.fileCount ?? 0)} of {formatCount(stored.fileTotal)},{" "}
                {formatBytes(stored.fileBytes ?? 0)}
                {stored.filePending ? `, ${formatCount(stored.filePending)} not made yet` : ""}
                {stored.fileFailed ? `, ${formatCount(stored.fileFailed)} can't be converted` : ""}
              </span>
            ) : null}
            {storage ? (
              <span>
                {formatBytes(storage.usage)}
                {storage.quota > 0 ? ` of ${formatBytes(storage.quota)}` : ""} used on this phone
              </span>
            ) : null}
          </div>
        ) : null}

        {syncing || background > 0 ? (
          <Button variant="secondary" className="min-h-11 flex-none" onClick={() => void stopOfflineSync()}>
            Stop sync
          </Button>
        ) : (
          <Button variant="secondary" className="min-h-11 flex-none" onClick={() => startOfflineSync()}>
            Sync for offline
          </Button>
        )}
        {stored ? (
          <Link
            href="/m/offline"
            className="inline-flex min-h-11 flex-none items-center justify-center rounded-md border border-line-strong bg-surface text-label font-medium"
          >
            Open offline view
          </Link>
        ) : null}

        <div className="flex justify-between gap-3 border-t border-line pt-1">
          {stored ? (
            <button
              type="button"
              disabled={syncing || clearing}
              onClick={() => void clear()}
              className="min-h-11 text-label font-medium text-ink-2 disabled:text-ink-3"
            >
              Clear offline data
            </button>
          ) : (
            <span />
          )}
          <ForgetButton />
        </div>
      </div>
    </>
  );
}

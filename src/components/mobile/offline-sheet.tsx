"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ForgetButton } from "@/components/mobile/forget-button";
import {
  clearOfflineData,
  nudgeOfflineSync,
  offlineSyncState,
  pauseOfflineSync,
  resumeOfflineSync,
  serverOfflineSyncState,
  startOfflineSync,
  subscribeOfflineSync,
} from "@/components/mobile/offline-sync-store";
import { PhoneSheet } from "@/components/mobile/phone/sheet";
import { useBackLayer } from "@/components/mobile/phone/use-back-layer";
import { Button, SwapLabel } from "@/components/ui/button";
import { useNow } from "@/components/use-now";
import { formatBytes, formatCount, formatRelative } from "@/lib/format";
import { describePhoneSync } from "@/lib/offline-status";
import { getStorageUsage } from "@/lib/offline-sync";
import type { StorageUsage } from "@/lib/offline-sync";

function useSyncState() {
  return useSyncExternalStore(subscribeOfflineSync, offlineSyncState, serverOfflineSyncState);
}

/** Starts the sync, and keeps it going, from whichever phone screen opens first. */
export function useOfflineAutoSync(): void {
  useEffect(() => {
    startOfflineSync();
  }, []);
}

export function OfflineSheet({ now: initialNow, onClose }: { now: number; onClose: () => void }) {
  const now = useNow(true, 30_000) || initialNow;
  const sync = useSyncState();
  const [storage, setStorage] = useState<StorageUsage | null>(null);
  const [clearing, setClearing] = useState(false);
  // "Check now" often finds nothing new, and then nothing else here changes: the button says that it looked.
  const [askedAt, setAskedAt] = useState<number | null>(null);
  const answered = askedAt !== null && sync.lastSyncedAt !== null && sync.lastSyncedAt >= askedAt;
  useEffect(() => {
    if (askedAt === null) return;
    // No answer comes from a PC that is gone, or from a sync busy copying, so the spinner also ends by itself.
    const timer = setTimeout(() => setAskedAt(null), answered ? 2000 : 4000);
    return () => clearTimeout(timer);
  }, [askedAt, answered]);

  function checkNow() {
    setAskedAt(Date.now());
    nudgeOfflineSync();
  }
  // Done, Back, the scrim and a drag down all slide the sheet out before it closes, like every phone sheet.
  const dismissRef = useRef<(() => void) | null>(null);
  const dismiss = () => dismissRef.current?.();
  useBackLayer(true, dismiss);

  const savedCopies = sync.copies.done;
  useEffect(() => {
    let cancelled = false;
    void getStorageUsage().then((usage) => {
      if (!cancelled) setStorage(usage);
    });
    return () => {
      cancelled = true;
    };
  }, [savedCopies, sync.phase]);

  async function clear() {
    if (clearing) return;
    setClearing(true);
    try {
      await clearOfflineData();
    } finally {
      setClearing(false);
    }
  }

  const { headline, detail } = describePhoneSync(sync);
  const showBar = sync.phase !== "disabled" && sync.phase !== "revoked" && sync.copies.planned > 0;
  const percent = showBar ? Math.min(100, Math.round((sync.copies.done / sync.copies.planned) * 100)) : 0;
  const hasData = sync.copies.done > 0 || sync.thumbs.done > 0;
  const enabled = sync.phase !== "disabled" && sync.phase !== "revoked";

  return (
    <PhoneSheet open role="dialog" aria-label="Offline on this phone" onClose={onClose} dismissRef={dismissRef} className="max-h-[85dvh]">
      <div className="flex flex-col gap-3.5 px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="flex items-center justify-between">
          <h2 className="m-0 text-title">Offline on this phone</h2>
          <button type="button" onClick={dismiss} className="min-h-11 pl-3 text-body font-semibold text-accent active:opacity-50">
            Done
          </button>
        </div>

        <div className="flex flex-col gap-1.5" role="status" aria-live="polite">
          <span className="tabular-nums">{headline}</span>
          {showBar ? (
            <span
              role="progressbar"
              aria-label="Offline copies saved"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              className="block h-1.5 overflow-hidden rounded-full bg-line"
            >
              <span className="block h-full rounded-full bg-primary transition-transform duration-400 ease-linear" style={{ transform: `translateX(${percent - 100}%)` }} />
            </span>
          ) : null}
          {detail ? <span className="text-small text-ink-2">{detail}</span> : null}
          {sync.phase === "waiting" && sync.waiting === "pc" && sync.errorDetail ? (
            <span className="font-mono text-small text-ink-3 break-all">{sync.errorDetail}</span>
          ) : null}
          {sync.background ? <span className="text-small text-ink-2">Android is saving copies in the background. You can close grabberX.</span> : null}
          {enabled && !sync.ffmpeg ? (
            <span className="text-small text-ink-2">Videos can&apos;t be prepared: the PC has no video converter.</span>
          ) : null}
          {sync.note ? <span className="text-small text-ink-2">{sync.note}</span> : null}
        </div>

        {enabled && hasData ? (
          <div className="flex flex-col rounded-lg bg-sunken px-3.5 py-3 text-small text-ink-2 tabular-nums">
            <span>
              {formatCount(sync.thumbs.done)} of {formatCount(sync.thumbs.total)} thumbnails
              {sync.lastSyncedAt ? `, checked ${formatRelative(new Date(sync.lastSyncedAt).toISOString(), new Date(now))}` : ""}
            </span>
            {sync.copies.planned > 0 ? (
              <span>
                Offline copies: {formatCount(sync.copies.done)} of {formatCount(sync.copies.planned)}, {formatBytes(sync.copies.bytes)}
                {sync.copies.pending > 0 ? `, ${formatCount(sync.copies.pending)} not made yet` : ""}
                {sync.copies.failed > 0 ? `, ${formatCount(sync.copies.failed)} can't be converted` : ""}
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

        {enabled ? (
          sync.phase === "paused" ? (
            <Button variant="secondary" className="min-h-11 flex-none" onClick={resumeOfflineSync}>
              Resume sync
            </Button>
          ) : (
            <div className="flex gap-2">
              <Button
                variant="secondary"
                className="min-h-11 flex-1"
                loading={askedAt !== null && !answered}
                onClick={checkNow}
              >
                <SwapLabel others={["Check now", "Checked"]}>{answered ? "Checked" : "Check now"}</SwapLabel>
              </Button>
              <Button variant="secondary" className="min-h-11 flex-1" onClick={pauseOfflineSync}>
                Pause sync
              </Button>
            </div>
          )
        ) : null}
        {hasData ? (
          <Link
            href="/m/offline"
            className="inline-flex min-h-11 flex-none items-center justify-center rounded-md bg-fill text-label text-accent transition-[scale] duration-120 ease-out active:scale-[0.97]"
          >
            Open offline view
          </Link>
        ) : null}

        <div className="flex justify-between gap-3 border-t border-line pt-1">
          {hasData ? (
            <button
              type="button"
              disabled={clearing}
              onClick={() => void clear()}
              className="min-h-11 text-label text-accent active:opacity-50 disabled:text-ink-3"
            >
              Clear offline data
            </button>
          ) : (
            <span />
          )}
          <ForgetButton />
        </div>
      </div>
    </PhoneSheet>
  );
}

"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { clearStorageAction, setStorageLimitAction } from "@/app/settings/storage-actions";
import { OfflineSettingsForm } from "@/components/offline-settings-form";
import { SettingsTabLink } from "@/components/settings-tab-link";
import { SizeLimit } from "@/components/size-limit";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Group, Row } from "@/components/ui/group";
import { Notice } from "@/components/ui/notice";
import { formatBytes } from "@grabberx/shared/lib/format";
import { isPcClearable, isPcLimited, PC_LIMITS, PC_STORAGE_IDS, PC_STORAGE_TEXT, pcItem, storageParts, THUMBS_TRIM_TO, totalBytes } from "@grabberx/shared/lib/storage";
import type { PcClearable, PcLimited, PcStorage, PcStorageId } from "@grabberx/shared/lib/storage";

/** Where what can't be cleared here is looked after. */
const ELSEWHERE: Partial<Record<PcStorageId, ReactNode>> = {
  driveKept: <SettingsTabLink tab="drive">Choose accounts</SettingsTabLink>,
  aiEngine: <SettingsTabLink tab="motion">Open Motion</SettingsTabLink>,
};

/** Settings → Storage: what grabberX stores besides the library, what each may take, and how to clear it. */
export function StorageSettings({ limits, offline }: { limits: Record<PcLimited, number>; offline: Omit<ComponentProps<typeof OfflineSettingsForm>, "storageChanged"> }) {
  const root = useRef<HTMLElement>(null);
  const [storage, setStorage] = useState<PcStorage | null>(null);
  const [saved, setSaved] = useState(limits);
  const [asking, setAsking] = useState<PcClearable>("thumbs");
  const [open, setOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  /** The last look at the sizes failed. Said where they go, so it goes by itself with the next look that works. */
  const [unread, setUnread] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const next = (await fetch("/api/storage", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null)) as PcStorage | null;
    if (next) setStorage(next);
    setUnread(next === null);
  }, []);

  // Every tab stays mounted, and looking at every file takes a moment: only once this one shows, and each time it does.
  useEffect(() => {
    const watcher = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) void load();
    });
    if (root.current) watcher.observe(root.current);
    return () => watcher.disconnect();
  }, [load]);

  async function clear() {
    setClearing(true);
    const result = await clearStorageAction(asking).catch(() => null);
    setError(result?.ok ? null : (result?.error ?? "That couldn't be cleared. Try again."));
    await load();
    setClearing(false);
    setOpen(false);
  }

  async function setLimit(id: PcLimited, limitMB: number) {
    const result = await setStorageLimitAction(id, limitMB);
    if (result.ok) {
      setSaved((current) => ({ ...current, [id]: limitMB }));
      void load();
    }
    return result;
  }

  const asked = pcItem(storage, asking)?.bytes ?? 0;
  return (
    <section ref={root} className="flex flex-col gap-5" aria-labelledby="storage-title">
      <h2 id="storage-title" className="m-0 px-3.5 text-title glass:px-4.5">
        Storage
      </h2>
      <StorageOverview storage={storage} unread={unread} onRetry={() => void load()} />
      {error ? (
        <Notice tone="danger" onClose={() => setError(null)}>
          {error}
        </Notice>
      ) : null}

      <Group title="On this PC">
        {PC_STORAGE_IDS.map((id) => {
          const text = PC_STORAGE_TEXT[id];
          const item = pcItem(storage, id);
          return (
            <Row key={id} label={text.label} hint={text.hint} className="min-h-14">
              <span data-storage={id} className="min-w-16 text-right text-ink-2 tabular-nums">
                {item ? formatBytes(item.bytes) : ""}
              </span>
              {isPcLimited(id) ? (
                <SizeLimit
                  title={`Limit for ${text.label.charAt(0).toLowerCase()}${text.label.slice(1)}`}
                  value={saved[id]}
                  range={PC_LIMITS[id]}
                  usedBytes={item?.bytes}
                  freeBytes={item?.freeBytes}
                  room={id === "thumbs" ? { trimTo: THUMBS_TRIM_TO } : undefined}
                  first={text.first}
                  onSave={(mb) => setLimit(id, mb!)}
                />
              ) : null}
              {isPcClearable(id) ? (
                <Button
                  size="sm"
                  aria-label={`Clear ${text.label}`}
                  disabled={!item || item.bytes === 0}
                  onClick={() => {
                    setAsking(id);
                    setOpen(true);
                  }}
                >
                  Clear
                </Button>
              ) : null}
              {ELSEWHERE[id]}
            </Row>
          );
        })}
        <Row label="Library" hint="Your downloads aren't part of the sizes above, and nothing here deletes them.">
          <Link href="/library?view=storage" className="text-small text-link hover:underline">
            Size by account
          </Link>
        </Row>
      </Group>

      <OfflineSettingsForm {...offline} storageChanged={load} />

      <Alert open={open} title={`Clear ${PC_STORAGE_TEXT[asking].label}?`} confirmLabel="Clear" busy={clearing} onCancel={() => setOpen(false)} onConfirm={() => void clear()}>
        This frees {formatBytes(asked)}. {PC_STORAGE_TEXT[asking].ask}
      </Alert>
    </section>
  );
}

function StorageOverview({ storage, unread, onRetry }: { storage: PcStorage | null; unread: boolean; onRetry: () => void }) {
  const items = PC_STORAGE_IDS.map((id) => ({ label: PC_STORAGE_TEXT[id].label, bytes: pcItem(storage, id)?.bytes ?? 0 }));
  const parts = storageParts(items);
  return (
    <Group>
      <div data-group-text className="flex flex-col gap-3 px-3.5 py-3.5 glass:px-4.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <span className="text-stat tabular-nums">{storage ? formatBytes(totalBytes(storage.items)) : unread ? "Sizes couldn't be read" : "Reading sizes…"}</span>
          <span className="text-small text-ink-2 tabular-nums">
            {unread ? (
              <button type="button" onClick={onRetry} className="text-link hover:underline">
                Try again
              </button>
            ) : storage ? (
              storage.freeBytes === null ? "Used on this PC" : `Used on this PC · ${formatBytes(storage.freeBytes)} free`
            ) : null}
          </span>
        </div>
        <div aria-hidden="true" className="flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-fill">
          {parts.map((part) => (
            <span key={part.label} title={`${part.label}, ${formatBytes(part.bytes)}`} className="min-w-1 bg-(--part) dark:bg-(--part-dark)" style={{ flexGrow: part.share, "--part": part.light, "--part-dark": part.dark } as CSSProperties} />
          ))}
        </div>
        {/* Every name has its place from the start, so the sizes that arrive move nothing. */}
        <ul className="m-0 grid list-none grid-cols-2 gap-x-4 gap-y-1 p-0 text-small text-ink-2">
          {items.map(({ label }) => {
            const part = parts.find((entry) => entry.label === label);
            return (
              <li key={label} className={`flex min-w-0 items-center gap-1.5 ${storage && !part ? "opacity-50" : ""}`}>
                <span
                  aria-hidden="true"
                  className="size-2 flex-none rounded-full bg-(--part) dark:bg-(--part-dark)"
                  style={{ "--part": part?.light ?? "var(--color-fill-2)", "--part-dark": part?.dark ?? "var(--color-fill-2)" } as CSSProperties}
                />
                <span className="truncate">{label}</span>
              </li>
            );
          })}
        </ul>
      </div>
    </Group>
  );
}

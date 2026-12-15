"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { clearPhoneCopiesAction } from "@/app/library/storage-actions";
import { Button } from "@/components/ui/button";
import { Group, Row } from "@/components/ui/group";
import { accountBytes } from "@/lib/storage";
import type { KindTotal, StorageOverview } from "@/lib/storage";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";

const kind = (total: KindTotal, one: string, many: string) => `${formatCount(total.files)} ${total.files === 1 ? one : many}, ${formatBytes(total.bytes)}`;

/** How much each account takes on this PC, largest first, and grabberX's own caches with what can be cleared. */
export function StorageView({ overview }: { overview: StorageOverview }) {
  const router = useRouter();
  const [clearing, startClearing] = useTransition();
  const [note, setNote] = useState<{ text: string; danger: boolean } | null>(null);
  const library = overview.accounts.reduce((sum, account) => sum + accountBytes(account), 0);
  const largest = Math.max(1, ...overview.accounts.map(accountBytes));
  const { thumbnails, phoneCopies, processedVideos } = overview.caches;

  function clear() {
    startClearing(async () => {
      const result = await clearPhoneCopiesAction().catch(() => null);
      if (!result?.ok) {
        setNote({ text: result?.error ?? "The copies couldn't be cleared. Try again.", danger: true });
        return;
      }
      setNote({ text: `Freed ${formatBytes(result.data)}.`, danger: false });
      router.refresh();
    });
  }

  return (
    <>
      <div>
        <h1 className="m-0 text-display">Storage</h1>
        <p className="m-0 text-ink-2 tabular-nums">
          The library takes {formatBytes(library)}; grabberX&apos;s own copies take {formatBytes(thumbnails + phoneCopies + processedVideos)}.
        </p>
      </div>

      <Group title="grabberX's copies">
        <Row label="Thumbnails" hint="Made again as you scroll, and trimmed when they pass 1 GB.">
          <span className="text-ink-2 tabular-nums">{formatBytes(thumbnails)}</span>
        </Row>
        <Row
          label="Copies for phones"
          hint={
            overview.offlineOn
              ? "Made for phones that keep the library offline. Cleared, they are made again for them."
              : "Left from when phones kept the library offline. Nothing makes them now."
          }
        >
          <span className="text-ink-2 tabular-nums">{formatBytes(phoneCopies)}</span>
          <Button size="sm" loading={clearing} disabled={phoneCopies === 0} onClick={clear}>
            Clear
          </Button>
        </Row>
        <Row label="Processed videos" hint="Smoothed videos kept to play at once.">
          <span className="text-ink-2 tabular-nums">{formatBytes(processedVideos)}</span>
          <Link href="/settings/videos" className="text-small text-accent hover:underline">
            Manage
          </Link>
        </Row>
      </Group>
      {/* Its place is kept, so the accounts below don't move when the result comes. */}
      <p role="status" className={`-mt-3 m-0 min-h-[18px] px-3.5 text-small ${note?.danger ? "text-danger" : "text-ink-2"}`}>
        {note?.text}
      </p>

      <Group title="Accounts" foot="Files only on Google Drive take nothing on this PC and aren't counted.">
        {overview.accounts.length === 0 ? (
          <Row label="No accounts yet" />
        ) : (
          overview.accounts.map((account) => {
            const bytes = accountBytes(account);
            return (
              <Row
                key={account.folder}
                label={
                  <Link href={`/library/${encodeURIComponent(account.folder)}`} className="hover:underline">
                    {account.folder}
                  </Link>
                }
                hint={[kind(account.images, "photo", "photos"), kind(account.videos, "video", "videos"), account.remote ? `${formatCount(account.remote)} on Drive only` : null].filter(Boolean).join(" · ")}
              >
                <span aria-hidden="true" className="hidden h-1.5 w-28 overflow-hidden rounded-full bg-fill sm:block">
                  <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(2, (bytes / largest) * 100)}%` }} />
                </span>
                <span className="w-20 text-right tabular-nums">{formatBytes(bytes)}</span>
              </Row>
            );
          })
        )}
      </Group>
    </>
  );
}

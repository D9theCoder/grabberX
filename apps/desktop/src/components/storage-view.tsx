import Link from "next/link";
import { Group, Row } from "@/components/ui/group";
import { accountBytes } from "@/lib/storage";
import type { KindTotal, StorageOverview } from "@/lib/storage";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";

const kind = (total: KindTotal, one: string, many: string) => `${formatCount(total.files)} ${total.files === 1 ? one : many}, ${formatBytes(total.bytes)}`;

/** How much each account takes on this PC, largest first. */
export function StorageView({ overview }: { overview: StorageOverview }) {
  const library = overview.accounts.reduce((sum, account) => sum + accountBytes(account), 0);
  const largest = Math.max(1, ...overview.accounts.map(accountBytes));

  return (
    <>
      <div>
        <h1 className="m-0 text-display">Storage</h1>
        <p className="m-0 text-ink-2 tabular-nums">The library takes {formatBytes(library)} on this PC.</p>
      </div>

      <Group>
        <Row label="What grabberX itself stores" info="Copies for phones, thumbnails, processed videos and opened Drive files.">
          <Link href="/settings?tab=storage" className="text-small text-link hover:underline">
            Open Settings → Storage
          </Link>
        </Row>
      </Group>

      <Group title="Accounts" info="Files only on Google Drive take nothing on this PC and aren't counted.">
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
                  <span className="block h-full rounded-full bg-link" style={{ width: `${Math.max(2, (bytes / largest) * 100)}%` }} />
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

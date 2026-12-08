"use client";

import Link from "next/link";
import { useState } from "react";
import type { LibraryRow } from "@/app/library/library-data";
import { useContextMenu } from "@/components/context-menu";
import { MoreIcon } from "@/components/icons";
import type { AccountActions } from "@/components/library/use-account-actions";
import { CoverPicture } from "@/components/library-cover";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/cn";
import type { AccountCard } from "@/lib/gallery";
import { formatBytes, formatCount, formatRelative } from "@/lib/format";
import { siteDef } from "@/lib/sites";
import type { SiteId } from "@/lib/spec";

export interface LibraryMessage {
  tone: "info" | "danger";
  text: string;
}

type StatusFilter = "all" | "needsUpdate" | "upToDate" | "failed" | "paused";
type SiteFilter = "all" | SiteId;

const STATUS_FILTERS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "Any status" },
  { value: "needsUpdate", label: "Needs update" },
  { value: "upToDate", label: "Up to date" },
  { value: "failed", label: "Failed" },
  { value: "paused", label: "Paused" },
];

const CELL = "px-2.5 py-1.5 first:rounded-l-md last:rounded-r-md";
const CHECKBOX = "block size-3.5 accent-primary";

/** The Library's List view. Rows arrive sorted and already narrowed by the search field. */
export function LibraryTable({
  rows,
  cards,
  now,
  actions,
  stale,
}: {
  rows: LibraryRow[];
  cards: Record<string, AccountCard | null>;
  now: number;
  actions: AccountActions;
  /** Folders the last update check found new files for, with the label to show. */
  stale: ReadonlyMap<string, string>;
}) {
  const menu = useContextMenu();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [siteFilter, setSiteFilter] = useState<SiteFilter>("all");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const { busy, isPaused } = actions;

  const relative = (iso: string) => formatRelative(iso, new Date(now));
  const sitesPresent = [...new Set(rows.flatMap((row) => (row.entry.site ? [row.entry.site] : [])))];
  const staleFolders = rows
    .filter((row) => !row.entry.upToDate && !isPaused(row.entry.folder))
    .map((row) => row.entry.folder);

  const visible = rows.filter((row) => {
    if (siteFilter !== "all" && row.entry.site !== siteFilter) return false;
    if (statusFilter === "upToDate" && !row.entry.upToDate) return false;
    if (statusFilter === "needsUpdate" && row.entry.upToDate) return false;
    if (statusFilter === "failed" && !row.entry.lastRunFailed) return false;
    if (statusFilter === "paused" && !isPaused(row.entry.folder)) return false;
    return true;
  });

  const visibleFolders = visible.map((row) => row.entry.folder);
  const allVisibleSelected = visibleFolders.length > 0 && visibleFolders.every((folder) => selected.has(folder));

  function toggleSelected(folder: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(folder)) next.delete(folder);
      else next.add(folder);
      return next;
    });
  }

  function toggleSelectAllVisible() {
    setSelected((current) => {
      const next = new Set(current);
      for (const folder of visibleFolders) {
        if (allVisibleSelected) next.delete(folder);
        else next.add(folder);
      }
      return next;
    });
  }

  // After a check, its own button knows more than the run history does.
  const someStale = stale.size === 0 && staleFolders.length > 0 && staleFolders.length < rows.length;
  /** "…" while the folder is being read, a dash if it couldn't be. */
  const stat = (folder: string, read: (card: AccountCard) => string) => {
    const card = cards[folder];
    return card ? read(card) : card === null ? "—" : "…";
  };

  function status({ entry }: LibraryRow) {
    const found = stale.get(entry.folder);
    const ran = entry.lastRunAt ? relative(entry.lastRunAt) : "";
    if (busy === entry.folder) return <span>Starting…</span>;
    if (found) return <span className="font-medium text-accent">{found}</span>;
    if (isPaused(entry.folder)) return <span>Paused</span>;
    if (entry.lastRunFailed) return <span className="text-danger">Failed{ran ? ` ${ran}` : ""}</span>;
    if (entry.upToDate) return <span title={ran ? `Last run ${ran}` : undefined}>Up to date</span>;
    return <span>{ran ? `Last run ${ran}` : "No runs yet"}</span>;
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select label="Status" value={statusFilter} onChange={setStatusFilter} options={STATUS_FILTERS} />
        {sitesPresent.length > 1 ? (
          <Select<SiteFilter>
            label="Site"
            value={siteFilter}
            onChange={setSiteFilter}
            options={[
              { value: "all", label: "All sites" },
              ...sitesPresent.map((site) => ({ value: site, label: siteDef(site).label })),
            ]}
          />
        ) : null}
        {selected.size > 0 ? (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              loading={busy === "selected"}
              disabled={busy !== null}
              onClick={() => actions.updateMany([...selected], "selected", () => setSelected(new Set()))}
            >
              Update selected ({formatCount(selected.size)})
            </Button>
            <Button variant="plain" size="sm" disabled={busy !== null} onClick={() => setSelected(new Set())}>
              Clear
            </Button>
          </div>
        ) : someStale ? (
          <Button
            size="sm"
            className="ml-auto"
            loading={busy === "stale"}
            disabled={busy !== null}
            onClick={() => actions.updateMany(staleFolders, "stale")}
          >
            Update stale ({formatCount(staleFolders.length)})
          </Button>
        ) : null}
      </div>

      {visible.length === 0 ? (
        <p className="text-ink-2">No accounts match these filters.</p>
      ) : (
        <table className="w-full table-fixed border-collapse text-left">
          <thead>
            <tr className="border-b border-line text-small text-ink-2">
              <th className="w-9 px-2.5 py-1.5">
                <input
                  type="checkbox"
                  aria-label="Select all visible accounts"
                  checked={allVisibleSelected}
                  onChange={toggleSelectAllVisible}
                  className={CHECKBOX}
                />
              </th>
              <th className="px-2.5 py-1.5 font-medium">Account</th>
              <th className="w-20 px-2.5 py-1.5 font-medium">Files</th>
              <th className="w-24 px-2.5 py-1.5 font-medium max-sm:hidden">Size</th>
              <th className="w-36 px-2.5 py-1.5 font-medium max-lg:hidden">Updates</th>
              <th className="w-28 px-2.5 py-1.5">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const { entry } = row;
              const card = cards[entry.folder];
              const cover = card?.covers[0];
              const openMenu = (event: React.MouseEvent) => {
                event.preventDefault();
                menu.open(event, `Actions for ${entry.folder}`, actions.menuFor(entry.folder));
              };
              return (
                <tr key={entry.folder} onContextMenu={openMenu} className="odd:bg-sunken">
                  <td className={CELL}>
                    <input
                      type="checkbox"
                      aria-label={`Select ${entry.folder}`}
                      checked={selected.has(entry.folder)}
                      onChange={() => toggleSelected(entry.folder)}
                      className={CHECKBOX}
                    />
                  </td>
                  <td className={CELL}>
                    <Link href={`/library/${encodeURIComponent(entry.folder)}`} className="flex min-w-0 items-center gap-2.5">
                      <span aria-hidden="true" className="relative size-7.5 flex-none overflow-hidden rounded-sm bg-fill">
                        {cover ? <CoverPicture account={entry.folder} item={cover} size={240} /> : null}
                      </span>
                      <span className="min-w-0 truncate">{entry.folder}</span>
                      {entry.site ? <span className="flex-none text-small text-ink-2 max-md:hidden">{siteDef(entry.site).label}</span> : null}
                    </Link>
                  </td>
                  <td
                    className={cn(CELL, "tabular-nums", !card && "text-ink-3")}
                    title={card ? `${formatCount(card.images)} photos, ${formatCount(card.videos)} videos` : undefined}
                  >
                    {stat(entry.folder, (loaded) => formatCount(loaded.images + loaded.videos))}
                  </td>
                  <td className={cn(CELL, "whitespace-nowrap tabular-nums max-sm:hidden", !card && "text-ink-3")}>
                    {stat(entry.folder, (loaded) => formatBytes(loaded.bytes))}
                  </td>
                  <td className={cn(CELL, "truncate text-ink-2 max-lg:hidden")}>{status(row)}</td>
                  <td className={CELL}>
                    <div className="flex justify-end gap-1">
                      <Button
                        size="sm"
                        variant="plain"
                        loading={busy === entry.folder}
                        disabled={busy !== null}
                        onClick={() => actions.update(entry.folder)}
                      >
                        Update
                      </Button>
                      <Button size="sm" variant="ghost" aria-label={`More actions for ${entry.folder}`} aria-haspopup="menu" onClick={openMenu}>
                        <MoreIcon strokeWidth={2.5} />
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

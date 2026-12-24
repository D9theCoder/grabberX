"use client";

import { SiteTag } from "@/components/site-tag";
import { albumName } from "@grabberx/shared/lib/album-name";
import Link from "next/link";
import { useState } from "react";
import type { LibraryRow } from "@/app/library/library-data";
import { AlertIcon, MoreIcon } from "@/components/icons";
import { mixedSiteNames } from "@grabberx/shared/lib/site-split";
import { PausedMark } from "@/components/paused-mark";
import type { AccountActions } from "@/components/library/use-account-actions";
import { CoverPicture } from "@/components/library-cover";
import { useShadcn } from "@/components/look-provider";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/shadcn/empty";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/shadcn/table";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/cn";
import { HEALTH_COPY } from "@grabberx/shared/lib/account-health";
import type { AccountCard } from "@grabberx/shared/lib/gallery";
import { formatBytes, formatCount, formatRelative } from "@grabberx/shared/lib/format";
import { siteDef } from "@grabberx/shared/lib/sites";
import type { SiteId } from "@grabberx/shared/lib/spec";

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

/** Kept while the app is open, so coming back from an album finds the same list. */
const lastFilters: { status: StatusFilter; site: SiteFilter } = { status: "all", site: "all" };

/** The parts of the list, plain or shadcn's. */
const SHADCN_PARTS = { Table, Header: TableHeader, Body: TableBody, Row: TableRow, Head: TableHead, Cell: TableCell };
const PLAIN_PARTS = { Table: "table", Header: "thead", Body: "tbody", Row: "tr", Head: "th", Cell: "td" } as unknown as typeof SHADCN_PARTS;

const CELL = "px-2.5 py-1.5 first:rounded-l-md last:rounded-r-md";

/** The Library's List view. Rows arrive sorted and already narrowed by the search field. */
export function LibraryTable({
  rows,
  cards,
  now,
  actions,
  stale,
  selected,
  onSelected,
}: {
  rows: LibraryRow[];
  cards: Record<string, AccountCard | null>;
  now: number;
  actions: AccountActions;
  /** Folders the last update check found new files for, with the label to show. */
  stale: ReadonlyMap<string, string>;
  selected: ReadonlySet<string>;
  onSelected: (selected: ReadonlySet<string>) => void;
}) {
  const [statusFilter, setStatusNow] = useState(lastFilters.status);
  const [siteFilter, setSiteNow] = useState(lastFilters.site);
  const setStatusFilter = (next: StatusFilter) => {
    lastFilters.status = next;
    setStatusNow(next);
  };
  const setSiteFilter = (next: SiteFilter) => {
    lastFilters.site = next;
    setSiteNow(next);
  };
  const { busy, isPaused } = actions;
  const shadcn = useShadcn();
  const Part = shadcn ? SHADCN_PARTS : PLAIN_PARTS;
  const cell = shadcn ? "" : CELL;
  const head = shadcn ? "" : "px-2.5 py-1.5 font-medium";

  const relative = (iso: string) => formatRelative(iso, new Date(now));
  const sitesPresent = [...new Set(rows.flatMap((row) => (row.entry.site ? [row.entry.site] : [])))];

  // The chosen site stays on offer when a search leaves none of it, or the choice could not be undone.
  const sites = siteFilter === "all" || sitesPresent.includes(siteFilter) ? sitesPresent : [...sitesPresent, siteFilter];

  const visible = rows.filter((row) => {
    if (siteFilter !== "all" && row.entry.site !== siteFilter) return false;
    if (statusFilter === "upToDate" && !row.entry.upToDate) return false;
    if (statusFilter === "needsUpdate" && (row.entry.upToDate || row.entry.ownFiles || row.entry.needsAccount)) return false;
    if (statusFilter === "failed" && !row.entry.lastRunFailed && !row.entry.health) return false;
    if (statusFilter === "paused" && !isPaused(row.entry.folder)) return false;
    return true;
  });

  const visibleFolders = visible.map((row) => row.entry.folder);
  const allVisibleSelected = visibleFolders.length > 0 && visibleFolders.every((folder) => selected.has(folder));

  function toggleSelected(folder: string) {
    const next = new Set(selected);
    if (!next.delete(folder)) next.add(folder);
    onSelected(next);
  }

  function toggleSelectAllVisible() {
    const next = new Set(selected);
    for (const folder of visibleFolders) {
      if (allVisibleSelected) next.delete(folder);
      else next.add(folder);
    }
    onSelected(next);
  }

  /** "…" while the folder is being read, a dash if it couldn't be. */
  const stat = (folder: string, read: (card: AccountCard) => string) => {
    const card = cards[folder];
    return card ? read(card) : card === null ? "—" : "…";
  };

  function status({ entry }: LibraryRow) {
    const found = stale.get(entry.folder);
    const ran = entry.lastRunAt ? relative(entry.lastRunAt) : "";
    if (busy === entry.folder) return <span>Starting…</span>;
    if (entry.mixedSites) {
      const names = mixedSiteNames(entry.mixedSites);
      return (
        <button
          type="button"
          onClick={() => actions.split(entry.folder)}
          title={`Holds ${names}. Split into separate folders so each site updates on its own.`}
          className="inline-flex items-center gap-1 font-medium text-warn hover:underline"
        >
          <AlertIcon className="size-3.5 shrink-0" />
          <span>Mixed sites</span>
        </button>
      );
    }
    if (entry.ownFiles) return <span>Your own files</span>;
    if (entry.needsAccount) {
      return (
        <button type="button" onClick={() => actions.setAccount(entry.folder)} aria-label={`Set account of ${entry.folder}`} className="font-medium text-link hover:underline">
          Set account
        </button>
      );
    }
    if (found) return <span className="font-medium text-link">{found}</span>;
    const health = entry.health && entry.health !== "failed" ? HEALTH_COPY[entry.health] : null;
    if (isPaused(entry.folder)) {
      return (
        <span className="inline-flex max-w-full items-center gap-1.5" title={health?.long}>
          <PausedMark />
          {health ? <span className="truncate">{health.short}</span> : null}
        </span>
      );
    }
    if (health) {
      return (
        <span className="text-danger" title={health.long}>
          {health.short}
        </span>
      );
    }
    if (entry.lastRunFailed) return <span className="text-danger">Failed{ran ? ` ${ran}` : ""}</span>;
    if (entry.upToDate) return <span title={ran ? `Last run ${ran}` : undefined}>Up to date</span>;
    return <span>{ran ? `Last run ${ran}` : "No runs yet"}</span>;
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select label="Status" value={statusFilter} onChange={setStatusFilter} options={STATUS_FILTERS} />
        {sites.length > 1 || siteFilter !== "all" ? (
          <Select<SiteFilter>
            label="Site"
            value={siteFilter}
            onChange={setSiteFilter}
            options={[
              { value: "all", label: "All sites" },
              ...sites.map((site) => ({ value: site, label: siteDef(site).label })),
            ]}
          />
        ) : null}
      </div>

      {visible.length === 0 ? (
        shadcn ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No accounts match these filters</EmptyTitle>
              <EmptyDescription>Choose Any status to see them all.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <p className="text-ink-2">No accounts match these filters.</p>
        )
      ) : (
        <Part.Table className={shadcn ? "table-fixed" : "w-full table-fixed border-collapse text-left"}>
          <Part.Header>
            <Part.Row className={shadcn ? undefined : "border-b border-line text-small text-ink-2"}>
              <Part.Head className={cn(head, "w-10")}>
                <Checkbox label="Select all visible accounts" checked={allVisibleSelected} onChange={toggleSelectAllVisible} />
              </Part.Head>
              <Part.Head className={head}>Account</Part.Head>
              <Part.Head className={cn(head, "w-20")}>Files</Part.Head>
              <Part.Head className={cn(head, "w-24 max-sm:hidden")}>Size</Part.Head>
              <Part.Head className={cn(head, "w-36 max-lg:hidden")}>Updates</Part.Head>
              <Part.Head className={cn(head, "w-12")}>
                <span className="sr-only">Actions</span>
              </Part.Head>
            </Part.Row>
          </Part.Header>
          <Part.Body>
            {visible.map((row) => {
              const { entry } = row;
              const card = cards[entry.folder];
              const cover = card?.covers[0];
              return (
                <Part.Row key={entry.folder} onContextMenu={(event) => actions.openMenu(event, entry.folder)} className={shadcn ? undefined : "odd:bg-sunken"}>
                  <Part.Cell className={cell}>
                    <Checkbox label={`Select ${entry.folder}`} checked={selected.has(entry.folder)} onChange={() => toggleSelected(entry.folder)} />
                  </Part.Cell>
                  <Part.Cell className={cell}>
                    <Link href={`/library/${encodeURIComponent(entry.folder)}`} className="flex min-w-0 items-center gap-2.5">
                      <span aria-hidden="true" className="relative size-7.5 flex-none overflow-hidden rounded-sm bg-fill">
                        {cover ? <CoverPicture account={entry.folder} item={cover} size={240} /> : null}
                      </span>
                      <span className="min-w-0 truncate">{albumName(entry)}</span>
                      <SiteTag album={entry} />
                    </Link>
                  </Part.Cell>
                  <Part.Cell
                    className={cn(cell, "tabular-nums", !card && "text-ink-3")}
                    title={card ? `${formatCount(card.images)} photos, ${formatCount(card.videos)} videos` : undefined}
                  >
                    {stat(entry.folder, (loaded) => formatCount(loaded.images + loaded.videos))}
                  </Part.Cell>
                  <Part.Cell className={cn(cell, "whitespace-nowrap tabular-nums max-sm:hidden", !card && "text-ink-3")}>
                    {stat(entry.folder, (loaded) => formatBytes(loaded.bytes))}
                  </Part.Cell>
                  <Part.Cell className={cn(cell, "truncate text-ink-2 max-lg:hidden")}>{status(row)}</Part.Cell>
                  <Part.Cell className={cell}>
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="ghost" aria-label={`More actions for ${entry.folder}`} aria-haspopup="menu" onClick={(event) => actions.openMenu(event, entry.folder)}>
                        <MoreIcon strokeWidth={2.5} />
                      </Button>
                    </div>
                  </Part.Cell>
                </Part.Row>
              );
            })}
          </Part.Body>
        </Part.Table>
      )}
    </div>
  );
}

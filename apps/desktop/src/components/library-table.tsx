"use client";

import { SiteTag } from "@/components/site-tag";
import { albumName } from "@grabberx/shared/lib/album-name";
import Link from "next/link";
import type { LibraryRow } from "@/app/library/library-data";
import { AlertIcon, ArrowDownIcon, MoreIcon } from "@/components/icons";
import { mixedSiteNames } from "@grabberx/shared/lib/site-split";
import { PausedMark } from "@/components/paused-mark";
import type { SortKey } from "@/components/library-view";
import type { AccountActions } from "@/components/library/use-account-actions";
import { CoverPicture } from "@/components/library-cover";
import { useShadcn } from "@/components/look-provider";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/shadcn/table";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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

export type StatusFilter = "all" | "needsUpdate" | "upToDate" | "failed" | "paused";
export type SiteFilter = "all" | SiteId;

export const STATUS_FILTERS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "Any status" },
  { value: "needsUpdate", label: "Needs update" },
  { value: "upToDate", label: "Up to date" },
  { value: "failed", label: "Failed" },
  { value: "paused", label: "Paused" },
];

/** The accounts with this status and from this site. */
export function filterRows(rows: readonly LibraryRow[], { status, site }: { status: StatusFilter; site: SiteFilter }, isPaused: (folder: string) => boolean): LibraryRow[] {
  return rows.filter(({ entry }) => {
    if (site !== "all" && entry.site !== site) return false;
    if (status === "upToDate") return Boolean(entry.upToDate);
    if (status === "needsUpdate") return !entry.upToDate && !entry.ownFiles && !entry.needsAccount;
    if (status === "failed") return Boolean(entry.lastRunFailed || entry.health);
    return status !== "paused" || isPaused(entry.folder);
  });
}

/** The sites the library has, and the chosen one also when none of it is left, or the choice could not be undone. */
export function siteOptions(rows: readonly LibraryRow[], chosen: SiteFilter): { value: SiteFilter; label: string }[] {
  const present = new Set(rows.flatMap(({ entry }) => (entry.site ? [entry.site] : [])));
  if (chosen !== "all") present.add(chosen);
  return [{ value: "all", label: "All sites" }, ...[...present].map((site) => ({ value: site, label: siteDef(site).label }))];
}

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
  sort,
  reversed,
  onSort,
}: {
  rows: LibraryRow[];
  cards: Record<string, AccountCard | null>;
  now: number;
  actions: AccountActions;
  /** Folders the last update check found new files for, with the label to show. */
  stale: ReadonlyMap<string, string>;
  selected: ReadonlySet<string>;
  onSelected: (selected: ReadonlySet<string>) => void;
  sort: SortKey;
  reversed: boolean;
  /** A heading was pressed; the one it is sorted by already turns the order round. */
  onSort: (sort: SortKey) => void;
}) {
  const { busy, isPaused } = actions;
  const shadcn = useShadcn();
  const Part = shadcn ? SHADCN_PARTS : PLAIN_PARTS;
  const cell = shadcn ? "" : CELL;
  const head = shadcn ? "" : "px-2.5 py-1.5 font-medium";

  const relative = (iso: string) => formatRelative(iso, new Date(now));
  const visibleFolders = rows.map((row) => row.entry.folder);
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

  /** A heading that sorts by its column. Names go up by themselves, amounts and dates down. */
  function heading(key: SortKey, label: string, className?: string) {
    const chosen = sort === key;
    const up = (key === "name") !== reversed;
    return (
      <Part.Head aria-sort={chosen ? (up ? "ascending" : "descending") : undefined} className={cn(head, className)}>
        <button type="button" onClick={() => onSort(key)} className={cn("inline-flex items-center gap-1 rounded-sm hover:text-ink", chosen && "text-ink")}>
          {label}
          {/* Its place is kept, so no heading moves when another is chosen. */}
          <ArrowDownIcon className={cn("size-3", !chosen && "invisible", up && "rotate-180")} />
        </button>
      </Part.Head>
    );
  }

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
    <Part.Table className={shadcn ? "table-fixed" : "w-full table-fixed border-collapse text-left"}>
      <Part.Header>
        <Part.Row className={shadcn ? undefined : "border-b border-line text-small text-ink-2"}>
          <Part.Head className={cn(head, "w-10")}>
            <Checkbox label="Select all visible accounts" checked={allVisibleSelected} onChange={toggleSelectAllVisible} />
          </Part.Head>
          {heading("name", "Account")}
          {heading("files", "Files", "w-24 text-right")}
          {heading("size", "Size", "w-28 text-right max-sm:hidden")}
          {heading("updated", "Updates", "w-40 max-lg:hidden")}
          <Part.Head className={cn(head, "w-12")}>
            <span className="sr-only">Actions</span>
          </Part.Head>
        </Part.Row>
      </Part.Header>
      <Part.Body>
        {rows.map((row) => {
          const { entry } = row;
          const card = cards[entry.folder];
          const cover = card?.covers[0];
          return (
            <Part.Row key={entry.folder} onContextMenu={(event) => actions.openMenu(event, entry.folder)} className={shadcn ? undefined : "hover:bg-fill"}>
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
                className={cn(cell, "text-right tabular-nums", !card && "text-ink-3")}
                title={card ? `${formatCount(card.images)} photos, ${formatCount(card.videos)} videos` : undefined}
              >
                {stat(entry.folder, (loaded) => formatCount(loaded.images + loaded.videos))}
              </Part.Cell>
              <Part.Cell className={cn(cell, "text-right whitespace-nowrap tabular-nums max-sm:hidden", !card && "text-ink-3")}>
                {stat(entry.folder, (loaded) => formatBytes(loaded.bytes))}
              </Part.Cell>
              <Part.Cell className={cn(cell, "truncate text-ink-2 max-lg:hidden")}>{status(row)}</Part.Cell>
              <Part.Cell className={cell}>
                <div className="flex justify-end gap-1">
                  <Button size="sm" variant="ghost" aria-label={`More actions for ${entry.folder}`} aria-haspopup="menu" aria-expanded={false} onClick={(event) => actions.openMenu(event, entry.folder)}>
                    <MoreIcon strokeWidth={2.5} />
                  </Button>
                </div>
              </Part.Cell>
            </Part.Row>
          );
        })}
      </Part.Body>
    </Part.Table>
  );
}

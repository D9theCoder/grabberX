"use client";

import { isAlbumNamed } from "@grabberx/shared/lib/album-name";
import { isSinglesFolder } from "@grabberx/shared/lib/singles";
import { previewTidy } from "@/app/library/actions";
import { useContextMenu } from "@/components/context-menu";
import { PostHits, postSearchHref, SearchMiss, usePostHits } from "@/components/gallery/post-hits";
import type { MenuEntry } from "@/components/context-menu";
import type { TidyItem } from "@grabberx/shared/lib/singles";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { compareViews } from "@grabberx/shared/lib/view-score";
import { DiskIcon, GridIcon, ListIcon, MoreIcon, PictureIcon, PlusIcon, SearchIcon, SelectIcon, StackIcon } from "@/components/icons";
import { AccountSelectionBar, DeleteAccountsDialog } from "@/components/library/account-selection";
import { captureCovers, coversAcross, settleCovers } from "@/components/library/cover-zoom";
import type { CoverSnapshot } from "@/components/library/cover-zoom";
import { DeleteFolderDialog } from "@/components/library/delete-folder";
import { AddFilesDialog, useNewFolder } from "@/components/library/own-files-dialogs";
import { RenameDialog } from "@/components/library/rename-dialog";
import { SetAccountDialog } from "@/components/library/set-account-dialog";
import { SplitFolderDialog } from "@/components/library/split-folder-dialog";
import { TidyDialog } from "@/components/library/tidy-dialog";
import { useGlass } from "@/components/look-provider";
import { mixedSiteNames, splitSummaryMessage } from "@grabberx/shared/lib/site-split";
import { UpdateLimitDialog } from "@/components/library/update-limit-dialog";
import { useAccountActions } from "@/components/library/use-account-actions";
import { useUpdateCheck } from "@/components/use-update-check";
import { LIBRARY_COLUMN_OPTIONS, parseLibraryColumns, stepLibraryColumns } from "@/lib/library-columns";
import type { LibraryColumns } from "@/lib/library-columns";
import { newFilesLabel, staleResults } from "@/lib/update-check";
import type { UpdateCheckState } from "@/lib/update-check";
import { useHydrated } from "@/lib/use-hydrated";
import type { LibraryRow } from "@/app/library/library-data";
import { useAccountCards } from "@/components/library-cover";
import { LibraryCovers } from "@/components/library-covers";
import type { AlbumSummary } from "@grabberx/shared/lib/albums";
import { filterRows, LibraryTable, siteOptions, STATUS_FILTERS } from "@/components/library-table";
import type { SiteFilter, StatusFilter } from "@/components/library-table";
import type { LibraryMessage } from "@/components/library-table";
import { GlassBar } from "@/components/ui/glass";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { SearchField } from "@/components/ui/search-field";
import { Segmented } from "@/components/ui/segmented";
import { Select } from "@/components/ui/select";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import type { AccountCard } from "@grabberx/shared/lib/gallery";

const PREFS_KEY = "grabberx.library";

const SORTS = [
  { value: "opened", label: "Last opened" },
  { value: "updated", label: "Last updated" },
  { value: "viewed", label: "Most viewed" },
  { value: "name", label: "Name" },
  { value: "size", label: "Size" },
] as const;
/** The table can also order by file count, as it did before. */
const TABLE_SORTS = [...SORTS, { value: "files", label: "Files" }] as const;

export type SortKey = (typeof TABLE_SORTS)[number]["value"];
type View = "covers" | "table";

interface Prefs {
  sort: SortKey;
  /** The other way round than the sort goes by itself: a second press on a heading of the list. */
  reversed: boolean;
  view: View;
  /** How many covers across the grid. */
  columns: LibraryColumns;
}

/** Kept while the app is open, so coming back from an album finds the same search. */
let lastQuery = "";
/** The same for what the list is narrowed to. */
let lastFilters: { status: StatusFilter; site: SiteFilter } = { status: "all", site: "all" };

const DEFAULT_PREFS: Prefs = { sort: "opened", reversed: false, view: "covers", columns: "auto" };

function readPrefs(): Prefs {
  try {
    const saved = JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<Prefs> | null;
    return {
      sort: TABLE_SORTS.find((option) => option.value === saved?.sort)?.value ?? DEFAULT_PREFS.sort,
      reversed: saved?.reversed === true,
      view: saved?.view === "table" ? "table" : DEFAULT_PREFS.view,
      columns: parseLibraryColumns(saved?.columns),
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function compare(sort: SortKey, cards: Record<string, AccountCard | null>) {
  const bytes = (row: LibraryRow) => cards[row.entry.folder]?.bytes ?? -1;
  const files = (row: LibraryRow) => {
    const card = cards[row.entry.folder];
    return card ? card.images + card.videos : -1;
  };
  const updated = (a: LibraryRow, b: LibraryRow) => (b.entry.lastRunAt ?? "").localeCompare(a.entry.lastRunAt ?? "");
  return (a: LibraryRow, b: LibraryRow) => {
    if (sort === "name") return a.entry.folder.localeCompare(b.entry.folder);
    if (sort === "size") return bytes(b) - bytes(a);
    if (sort === "files") return files(b) - files(a);
    if (sort === "updated") return updated(a, b);
    if (sort === "viewed") return compareViews(a.views ?? 0, b.views ?? 0) || (b.openedAt ?? 0) - (a.openedAt ?? 0) || a.entry.folder.localeCompare(b.entry.folder);
    return (b.openedAt ?? 0) - (a.openedAt ?? 0) || updated(a, b);
  };
}

const sizeOf = (card: AccountCard | null | undefined) => (card ? { files: card.images + card.videos, bytes: card.bytes } : null);

/** "/" focuses the search field from anywhere that isn't already taking text. */
function useSlashToSearch() {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
      const target = event.target as Element | null;
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='dialog']")) return;
      event.preventDefault();
      ref.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  return ref;
}

export function LibraryView({
  rows,
  now,
  initialCheck,
  albums = [],
}: {
  rows: LibraryRow[];
  now: number;
  initialCheck?: UpdateCheckState;
  /** The user's own albums, shown before the accounts. */
  albums?: AlbumSummary[];
}) {
  const cards = useAccountCards(rows);
  const router = useRouter();
  // Null until the saved choice can be read, so a remembered list never flashes covers first.
  const glass = useGlass();
  const hydrated = useHydrated();
  const saved = useMemo(() => (hydrated ? readPrefs() : null), [hydrated]);
  const [changed, setPrefs] = useState<Prefs | null>(null);
  const prefs = changed ?? saved;
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<LibraryMessage | null>(null);
  const [query, setQueryNow] = useState(lastQuery);
  const setQuery = (next: string) => {
    lastQuery = next;
    setQueryNow(next);
  };
  const [filters, setFiltersNow] = useState(lastFilters);
  const setFilters = (patch: Partial<typeof lastFilters>) => {
    lastFilters = { ...filters, ...patch };
    setFiltersNow(lastFilters);
  };
  const [dismissedMixed, setDismissedMixed] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [deletingMany, setDeletingMany] = useState<string[] | null>(null);
  const newFolder = useNewFolder();
  const notice = message ?? newFolder.said;
  const check = useUpdateCheck(rows, initialCheck);
  const actions = useAccountActions({
    busy,
    version: rows,
    driveOnly: (folder) => rows.some((row) => row.entry.folder === folder && row.entry.remote === true),
    isMixed: (folder) => rows.some((row) => row.entry.folder === folder && Boolean(row.entry.mixedSites?.length)),
    needsAccount: (folder) => rows.some((row) => row.entry.folder === folder && row.entry.needsAccount === true),
    hasNoAccount: (folder) => rows.some((row) => row.entry.folder === folder && isSinglesFolder(folder) && (row.entry.site ?? "url") === "url"),
    ownFiles: (folder) => rows.some((row) => row.entry.folder === folder && row.entry.ownFiles === true),
    onSelect: (folder) => {
      setSelecting(true);
      setSelected((current) => new Set([...current, folder]));
    },
    onBusy: setBusy,
    onMessage: setMessage,
  });
  const search = useSlashToSearch();
  const covers = useRef<HTMLUListElement>(null);
  const before = useRef<CoverSnapshot | null>(null);
  const [tidying, setTidying] = useState<TidyItem[] | null>(null);
  const [lookingToTidy, setLookingToTidy] = useState(false);
  const menu = useContextMenu();

  function choose(patch: Partial<Prefs>) {
    const next = { ...(prefs ?? DEFAULT_PREFS), ...patch };
    setPrefs(next);
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      /* the choice just isn't remembered */
    }
  }

  /** With nothing to tidy there is nothing to ask, so it is only said. */
  async function tidy() {
    setMessage(null);
    setLookingToTidy(true);
    const found = await previewTidy().catch(() => ({ ok: false, error: "The library couldn't be looked through. Try again." }) as const);
    setLookingToTidy(false);
    if (!found.ok) setMessage({ tone: "danger", text: found.error });
    else if (found.data.length === 0) setMessage({ tone: "info", text: "Nothing to tidy. Files from single links are all in Singles." });
    else setTidying(found.data);
  }

  /** `point` is the pointer of a zoom, whose cover stays under it. */
  function setColumns(next: LibraryColumns, point?: { x: number; y: number }) {
    if (next === (prefs?.columns ?? DEFAULT_PREFS.columns)) return;
    before.current = captureCovers(covers.current, point);
    choose({ columns: next });
  }

  function stepColumns(direction: -1 | 1, point: { x: number; y: number }) {
    setColumns(stepLibraryColumns(prefs?.columns ?? DEFAULT_PREFS.columns, coversAcross(covers.current), direction), point);
  }

  const view = prefs?.view ?? DEFAULT_PREFS.view;
  const options = view === "table" ? TABLE_SORTS : SORTS;
  const sort = options.find((option) => option.value === prefs?.sort)?.value ?? DEFAULT_PREFS.sort;
  const needle = query.trim().toLowerCase();
  const sorted = [...rows].sort(compare(sort, cards));
  if (prefs?.reversed) sorted.reverse();
  const named = sorted.filter((row) => isAlbumNamed(row.entry, needle));
  const shown = filterRows(named, filters, actions.isPaused);
  const filtered = filters.status !== "all" || filters.site !== "all";
  const sites = siteOptions(rows, filters.site);
  const foundAlbums = filtered || view === "table" ? [] : albums.filter((album) => album.name.toLowerCase().includes(needle));
  const hits = usePostHits(needle);
  const mixedRows = rows.filter((row) => row.entry.mixedSites && row.entry.mixedSites.length >= 2);
  const mixedKey = mixedRows.map((row) => `${row.entry.folder}:${row.entry.mixedSites!.join(",")}`).join("|");
  const showMixedNotice = mixedRows.length > 0 && dismissedMixed !== mixedKey;

  // Without the ones that were renamed or deleted since.
  const chosen = rows.filter((row) => selected.has(row.entry.folder)).map((row) => row.entry);
  const chosenFolders = chosen.map((entry) => entry.folder);
  const updatable = chosen.filter((entry) => !entry.remote && !entry.ownFiles && !entry.needsAccount).map((entry) => entry.folder);
  const showBar = view === "covers" ? selecting : chosen.length > 0;

  function endSelection() {
    setSelecting(false);
    setSelected(new Set());
  }

  function toggle(folder: string) {
    setSelecting(true);
    const next = new Set(selected);
    if (!next.delete(folder)) next.add(folder);
    setSelected(next);
  }

  useEffect(() => {
    if (!showBar) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("[role='dialog'], [role='alertdialog'], [role='menu']")) return;
      if ((event.target as Element | null)?.closest("input[type='search'], select")) return;
      endSelection();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showBar]);

  const totalOf = (folders: readonly string[]) => {
    const known = folders.map((folder) => sizeOf(cards[folder]));
    return known.every((size) => size !== null) ? { files: known.reduce((sum, size) => sum + size.files, 0), bytes: known.reduce((sum, size) => sum + size.bytes, 0) } : null;
  };

  const found = staleResults(check.state);
  const staleCounts = new Map(found.map((result) => [result.folder, result]));
  const staleLabels = new Map(found.map((result) => [result.folder, newFilesLabel(result)]));
  const complete = rows.every((row) => cards[row.entry.folder] !== undefined);
  let files = 0;
  let bytes = 0;
  for (const row of rows) {
    const card = cards[row.entry.folder];
    if (!card) continue;
    files += card.images + card.videos;
    bytes += card.bytes;
  }

  // What is done now and then, so the row above the covers holds only what is used on every visit.
  const more: MenuEntry[] = [
    { label: "New folder…", glassIcon: <PlusIcon />, onSelect: newFolder.open },
    { label: "Find posts", glassIcon: <SearchIcon />, onSelect: () => router.push("/library?view=search") },
    "separator",
    { label: "Duplicates", glassIcon: <StackIcon />, onSelect: () => router.push("/library?view=duplicates") },
    { label: "Storage", glassIcon: <DiskIcon />, onSelect: () => router.push("/library?view=storage") },
    { label: "Tidy up single files…", glassIcon: <PictureIcon />, onSelect: () => void tidy() },
    ...(view === "covers"
      ? (["separator", ...LIBRARY_COLUMN_OPTIONS.map(({ value, label }) => ({ label, checked: value === (prefs?.columns ?? DEFAULT_PREFS.columns), onSelect: () => setColumns(value) }))] as const)
      : []),
  ];

  return (
    <>
      <div data-toolbar="page" className="flex flex-wrap items-center gap-2 md:justify-end">
        <GlassBar>
          <SearchField
            ref={search}
            label="Search accounts and posts"
            placeholder="Search accounts and posts"
            shortcut="/"
            value={query}
            onChange={setQuery}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setQuery("");
                event.currentTarget.blur();
              }
              const first = needle ? shown[0] : undefined;
              if (event.key === "Enter" && first) router.push(`/library/${encodeURIComponent(first.entry.folder)}`);
              else if (event.key === "Enter" && needle) router.push(postSearchHref(query));
            }}
            className="max-md:order-first max-md:min-w-2/3 max-md:flex-1 md:mr-auto md:max-w-72 md:min-w-48 md:flex-1 md:glass:min-w-32"
          />
          <Select<SortKey> label="Sort accounts" value={sort} onChange={(value) => choose({ sort: value, reversed: false })} options={options} />
          <Select<StatusFilter> label="Status" value={filters.status} onChange={(status) => setFilters({ status })} options={STATUS_FILTERS} />
          {sites.length > 2 || filters.site !== "all" ? <Select<SiteFilter> label="Site" value={filters.site} onChange={(site) => setFilters({ site })} options={sites} /> : null}
          {view === "covers" ? (
            <Button aria-pressed={selecting} icon={glass ? undefined : <SelectIcon />} onClick={() => (selecting ? endSelection() : setSelecting(true))}>
              Select
            </Button>
          ) : null}
          {/* In a narrow window it stands beside the search, and everything else shares the row below. */}
          <div className="max-md:order-first">
            <Segmented
              label="View as"
              size="sm"
              value={view}
              onChange={(value) => choose({ view: value as View })}
              options={[
                { value: "covers", label: "Grid", icon: <GridIcon /> },
                { value: "table", label: "List", icon: <ListIcon /> },
              ]}
            />
          </div>
          <Button
            aria-label="More"
            aria-haspopup="menu"
            aria-expanded={false}
            title="More"
            className="glass:w-10 glass:!px-0"
            loading={lookingToTidy}
            onClick={(event) => menu.open(event, "More", more)}
          >
            <MoreIcon strokeWidth={2.5} className="size-4" />
          </Button>
        </GlassBar>
      </div>

      <div>
        <h1 className="m-0 text-display">Library</h1>
        {/* A result of an update joins the totals' line: on its own line it pushed every album down. */}
        <div className="mt-0.5 flex flex-wrap items-start gap-x-4">
          <p className="m-0 text-ink-2 tabular-nums">
            {formatCount(rows.length)} {rows.length === 1 ? "account" : "accounts"}
            {complete ? `, ${formatCount(files)} ${files === 1 ? "file" : "files"}, ${formatBytes(bytes)}` : "…"}
          </p>
          {notice ? (
            <Notice
              tone={notice.tone}
              onClose={() => {
                setMessage(null);
                newFolder.dismiss();
              }}
            >
              {notice.text}
            </Notice>
          ) : null}
        </div>
      </div>

      {showMixedNotice ? (
        <Notice
          tone="warning"
          title={
            mixedRows.length === 1
              ? `${mixedRows[0]!.entry.folder} mixes ${mixedSiteNames(mixedRows[0]!.entry.mixedSites!)}`
              : `${formatCount(mixedRows.length)} folders mix files from more than one site`
          }
          onClose={() => setDismissedMixed(mixedKey)}
          action={
            <Button size="sm" variant="primary" onClick={() => actions.split(mixedRows[0]!.entry.folder)}>
              Split {mixedRows[0]!.entry.folder}…
            </Button>
          }
        >
          {mixedRows.length === 1
            ? "Updates only check one site while they share a folder. Split it to give each site its own folder."
            : "Updates only check one site per folder. Split each marked folder so every site updates on its own."}
        </Notice>
      ) : null}

      {prefs === null ? null : shown.length === 0 && named.length > 0 ? (
        <p className="m-0 text-ink-2">
          No accounts match these filters.{" "}
          <button type="button" onClick={() => setFilters({ status: "all", site: "all" })} className="rounded-sm text-link hover:underline">
            Show them all
          </button>
        </p>
      ) : shown.length === 0 && foundAlbums.length === 0 ? (
        <SearchMiss query={query} found={hits} />
      ) : view === "table" ? (
        <LibraryTable
          rows={shown}
          cards={cards}
          now={now}
          actions={actions}
          stale={staleLabels}
          selected={selected}
          onSelected={setSelected}
          sort={sort}
          reversed={prefs.reversed}
          onSort={(key) => choose({ sort: key, reversed: key === sort && !prefs.reversed })}
        />
      ) : (
        <LibraryCovers
          listRef={covers}
          columns={prefs.columns}
          onColumnsShown={() => {
            settleCovers(covers.current, before.current);
            before.current = null;
          }}
          onStep={stepColumns}
          rows={shown}
          cards={cards}
          stale={staleCounts}
          actions={actions}
          selected={selecting ? selected : null}
          onToggle={toggle}
          albums={foundAlbums}
        />
      )}

      {needle ? <PostHits query={query} found={hits} /> : null}

      {showBar ? (
        <AccountSelectionBar
          count={chosen.length}
          allPaused={chosenFolders.every(actions.isPaused)}
          busy={busy !== null}
          canUpdate={updatable.length > 0}
          canDelete={chosen.length > 0}
          onSelectAll={() => setSelected(new Set([...selected, ...shown.map((row) => row.entry.folder)]))}
          onClear={() => setSelected(new Set())}
          onUpdate={() => actions.updateMany(updatable, "selected", endSelection)}
          onLimits={() => actions.limit(updatable)}
          onPause={() => actions.pauseMany(chosenFolders, !chosenFolders.every(actions.isPaused))}
          onDelete={() => setDeletingMany(chosenFolders)}
          onDone={endSelection}
        />
      ) : null}
      <DeleteAccountsDialog
        folders={deletingMany}
        size={deletingMany === null ? null : totalOf(deletingMany)}
        onClose={() => setDeletingMany(null)}
        onDeleted={(deleted) => {
          const left = chosenFolders.filter((folder) => !deleted.includes(folder));
          if (left.length === 0) endSelection();
          else setSelected(new Set(left));
          setDeletingMany((current) => current && current.filter((folder) => !deleted.includes(folder)));
          router.refresh();
        }}
      />
      <AddFilesDialog folder={actions.adding} onClose={() => actions.addFiles(null)} onMessage={setMessage} />
      <SetAccountDialog folder={actions.settingAccount} onClose={() => actions.setAccount(null)} onMessage={setMessage} />
      <RenameDialog folder={actions.renaming} onClose={() => actions.rename(null)} />
      <UpdateLimitDialog
        folders={actions.limiting}
        onClose={(done) => {
          if (done && (actions.limiting?.length ?? 0) > 1) endSelection();
          actions.limit(null);
        }}
        onMessage={setMessage}
      />
      <SplitFolderDialog
        folder={actions.splitting}
        onClose={() => actions.split(null)}
        onSplit={(result) => {
          setMessage({ tone: "info", text: splitSummaryMessage(result) });
          router.refresh();
        }}
      />
      <TidyDialog
        items={tidying}
        onClose={() => setTidying(null)}
        onDone={({ moved, left }) => {
          const files = `${formatCount(moved)} ${moved === 1 ? "file is" : "files are"} in Singles now.`;
          setMessage({ tone: left > 0 ? "danger" : "info", text: left > 0 ? `${files} ${formatCount(left)} couldn't be moved.` : files });
          router.refresh();
        }}
      />
      <DeleteFolderDialog
        folder={actions.deleting}
        driveOnly={rows.some((row) => row.entry.folder === actions.deleting && row.entry.remote === true)}
        size={actions.deleting === null ? null : sizeOf(cards[actions.deleting])}
        onClose={() => actions.askDelete(null)}
      />
    </>
  );
}

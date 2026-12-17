"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { compareViews } from "@grabberx/shared/lib/view-score";
import { updateAll, updateStale } from "@/app/library/actions";
import { ArrowDownIcon, GridIcon, ListIcon, ReloadIcon } from "@/components/icons";
import { captureCovers, coversAcross, settleCovers } from "@/components/library/cover-zoom";
import type { CoverSnapshot } from "@/components/library/cover-zoom";
import { DeleteFolderDialog } from "@/components/library/delete-folder";
import { RenameDialog } from "@/components/library/rename-dialog";
import { useAccountActions } from "@/components/library/use-account-actions";
import { UpdateCheckPanel } from "@/components/update-check-panel";
import { useUpdateCheck } from "@/components/use-update-check";
import { LIBRARY_COLUMN_OPTIONS, parseLibraryColumns, stepLibraryColumns } from "@/lib/library-columns";
import type { LibraryColumns } from "@/lib/library-columns";
import { newFilesLabel, staleResults } from "@/lib/update-check";
import type { UpdateCheckState } from "@/lib/update-check";
import type { LibraryRow } from "@/app/library/library-data";
import { useAccountCards } from "@/components/library-cover";
import { LibraryCovers } from "@/components/library-covers";
import type { AlbumSummary } from "@grabberx/shared/lib/albums";
import { LibraryTable } from "@/components/library-table";
import type { LibraryMessage } from "@/components/library-table";
import { Button } from "@/components/ui/button";
import { GlassBar } from "@/components/ui/glass";
import { Notice } from "@/components/ui/notice";
import { SearchField } from "@/components/ui/search-field";
import { Segmented } from "@/components/ui/segmented";
import { Select } from "@/components/ui/select";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import type { AccountCard } from "@grabberx/shared/lib/gallery";
import { notifyRunsChanged } from "@/lib/task-list";
import { updateAllMessage } from "@/lib/update-messages";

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

type SortKey = (typeof TABLE_SORTS)[number]["value"];
type View = "covers" | "table";

interface Prefs {
  sort: SortKey;
  view: View;
  /** How many covers across the grid. */
  columns: LibraryColumns;
}

const DEFAULT_PREFS: Prefs = { sort: "opened", view: "covers", columns: "auto" };

function readPrefs(): Prefs {
  try {
    const saved = JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<Prefs> | null;
    return {
      sort: TABLE_SORTS.find((option) => option.value === saved?.sort)?.value ?? DEFAULT_PREFS.sort,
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
  /** The user's own albums, shown after Favorites. */
  albums?: AlbumSummary[];
}) {
  const cards = useAccountCards(rows);
  const router = useRouter();
  // Null until the saved choice is read after mount, so a remembered list never flashes covers first.
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<LibraryMessage | null>(null);
  const [query, setQuery] = useState("");
  const [dismissed, setDismissed] = useState(false);
  const [, startTransition] = useTransition();
  const check = useUpdateCheck(rows, initialCheck);
  const actions = useAccountActions({
    busy,
    version: rows,
    driveOnly: (folder) => rows.some((row) => row.entry.folder === folder && row.entry.remote === true),
    onBusy: setBusy,
    onMessage: setMessage,
  });
  const search = useSlashToSearch();
  const covers = useRef<HTMLUListElement>(null);
  const before = useRef<CoverSnapshot | null>(null);

  useEffect(() => setPrefs(readPrefs()), []);

  function choose(patch: Partial<Prefs>) {
    const next = { ...(prefs ?? DEFAULT_PREFS), ...patch };
    setPrefs(next);
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      /* the choice just isn't remembered */
    }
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

  function queueUpdates(key: "*" | "checked", action: typeof updateAll) {
    setBusy(key);
    setMessage(null);
    startTransition(async () => {
      try {
        const result = await action();
        if (result.ok && result.data.started > 0) notifyRunsChanged();
        await check.reload();
        setMessage(result.ok ? updateAllMessage(result.data) : { tone: "danger", text: result.error });
      } catch {
        setMessage({ tone: "danger", text: "The updates couldn't be started." });
      } finally {
        setBusy(null);
      }
    });
  }

  function startCheck() {
    setDismissed(false);
    setMessage(null);
    void check.start().catch(() => setMessage({ tone: "danger", text: "The check couldn't be started." }));
  }

  const view = prefs?.view ?? DEFAULT_PREFS.view;
  const options = view === "table" ? TABLE_SORTS : SORTS;
  const sort = options.find((option) => option.value === prefs?.sort)?.value ?? DEFAULT_PREFS.sort;
  const needle = query.trim().toLowerCase();
  const shown = [...rows].sort(compare(sort, cards)).filter((row) => row.entry.folder.toLowerCase().includes(needle));

  const found = staleResults(check.state);
  const staleCounts = new Map(found.map((result) => [result.folder, result]));
  const staleLabels = new Map(found.map((result) => [result.folder, newFilesLabel(result)]));
  const complete = rows.every((row) => cards[row.entry.folder] !== undefined);
  let files = 0;
  let bytes = 0;
  let favorites = 0;
  for (const row of rows) {
    const card = cards[row.entry.folder];
    if (!card) continue;
    files += card.images + card.videos;
    bytes += card.bytes;
    favorites += card.favoriteCount;
  }
  const checking = check.state.status === "checking";
  const panelShown = check.state.status !== "idle" && !dismissed;

  return (
    <>
      <div data-toolbar="page" className="flex flex-wrap items-center justify-end gap-2">
        <GlassBar>
          <SearchField
            ref={search}
            label="Find an account"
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
            }}
            className="mr-auto w-full sm:w-52"
          />
          <Select<SortKey> label="Sort accounts" value={sort} onChange={(value) => choose({ sort: value })} options={options} />
          {view === "covers" ? (
            <Select<LibraryColumns>
              label="Covers per row"
              value={prefs?.columns ?? DEFAULT_PREFS.columns}
              onChange={(value) => setColumns(value)}
              options={LIBRARY_COLUMN_OPTIONS}
            />
          ) : null}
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
          <Button icon={<ArrowDownIcon />} loading={busy === "*"} disabled={busy !== null} onClick={() => queueUpdates("*", updateAll)}>
            Update all
          </Button>
          <Button
            icon={<ReloadIcon />}
            variant={panelShown && found.length > 0 ? "secondary" : "primary"}
            loading={checking}
            disabled={busy !== null}
            title="Looks for new files without downloading them"
            onClick={startCheck}
          >
            Check for updates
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
          <nav aria-label="Library tools" className="flex gap-3 text-ink-2">
            <Link href="/library?view=search" className="hover:text-ink hover:underline">
              Find posts
            </Link>
            <Link href="/library?view=duplicates" className="hover:text-ink hover:underline">
              Duplicates
            </Link>
            <Link href="/library?view=storage" className="hover:text-ink hover:underline">
              Storage
            </Link>
          </nav>
          {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
        </div>
      </div>

      {panelShown ? (
        <UpdateCheckPanel
          state={check.state}
          busy={busy !== null}
          updating={busy === "checked"}
          onCancel={() => void check.cancel().catch(() => undefined)}
          onUpdateStale={() => queueUpdates("checked", updateStale)}
          onDismiss={() => setDismissed(true)}
        />
      ) : null}

      {prefs === null ? null : needle && shown.length === 0 ? (
        <p className="m-0 text-ink-2">
          No account has that name.{" "}
          <Link href={`/library?view=search&q=${encodeURIComponent(query.trim())}`} className="text-link hover:underline">
            Look for it in posts
          </Link>
        </p>
      ) : view === "table" ? (
        <LibraryTable rows={shown} cards={cards} now={now} actions={actions} stale={staleLabels} />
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
          favorites={needle ? undefined : complete ? favorites : null}
          albums={needle ? albums.filter((album) => album.name.toLowerCase().includes(needle)) : albums}
        />
      )}

      <RenameDialog folder={actions.renaming} onClose={() => actions.rename(null)} onMessage={setMessage} />
      <DeleteFolderDialog
        folder={actions.deleting}
        size={actions.deleting === null ? null : sizeOf(cards[actions.deleting])}
        onClose={() => actions.askDelete(null)}
      />
    </>
  );
}

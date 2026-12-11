"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { updateAll, updateStale } from "@/app/library/actions";
import { ArrowDownIcon, GridIcon, ListIcon, ReloadIcon, SearchIcon } from "@/components/icons";
import { RenameDialog } from "@/components/library/rename-dialog";
import { useAccountActions } from "@/components/library/use-account-actions";
import { UpdateCheckPanel } from "@/components/update-check-panel";
import { useUpdateCheck } from "@/components/use-update-check";
import { newFilesLabel, staleResults } from "@/lib/update-check";
import type { UpdateCheckState } from "@/lib/update-check";
import type { LibraryRow } from "@/app/library/library-data";
import { useAccountCards } from "@/components/library-cover";
import { LibraryCovers } from "@/components/library-covers";
import { LibraryTable } from "@/components/library-table";
import type { LibraryMessage } from "@/components/library-table";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import { Select } from "@/components/ui/select";
import { formatBytes, formatCount } from "@/lib/format";
import type { AccountCard } from "@/lib/gallery";
import { notifyRunsChanged } from "@/lib/task-list";
import { updateAllMessage } from "@/lib/update-messages";

const PREFS_KEY = "grabberx.library";

const SORTS = [
  { value: "opened", label: "Last opened" },
  { value: "updated", label: "Last updated" },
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
}

const DEFAULT_PREFS: Prefs = { sort: "opened", view: "covers" };

function readPrefs(): Prefs {
  try {
    const saved = JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<Prefs> | null;
    return {
      sort: TABLE_SORTS.find((option) => option.value === saved?.sort)?.value ?? DEFAULT_PREFS.sort,
      view: saved?.view === "table" ? "table" : DEFAULT_PREFS.view,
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
    return (b.openedAt ?? 0) - (a.openedAt ?? 0) || updated(a, b);
  };
}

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

export function LibraryView({ rows, now, initialCheck }: { rows: LibraryRow[]; now: number; initialCheck?: UpdateCheckState }) {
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
  const actions = useAccountActions({ busy, onBusy: setBusy, onMessage: setMessage });
  const search = useSlashToSearch();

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
        <div data-search className="mr-auto flex h-control w-full items-center gap-1.5 rounded-md bg-fill px-2.5 focus-within:shadow-[0_0_0_3px_var(--color-focus)] sm:w-52">
          <SearchIcon className="size-3.5 flex-none text-ink-2" />
          <input
            ref={search}
            type="search"
            aria-label="Find an account"
            aria-keyshortcuts="/"
            placeholder="Search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setQuery("");
                event.currentTarget.blur();
              }
              const first = needle ? shown[0] : undefined;
              if (event.key === "Enter" && first) router.push(`/library/${encodeURIComponent(first.entry.folder)}`);
            }}
            className="h-full min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-ink-2"
          />
        </div>
        <Select<SortKey> label="Sort accounts" value={sort} onChange={(value) => choose({ sort: value })} options={options} />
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
        <div data-capsule className="contents">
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
        </div>
      </div>

      <div>
        <h1 className="m-0 text-display">Library</h1>
        {/* A result of an update joins the totals' line: on its own line it pushed every album down. */}
        <div className="mt-0.5 flex flex-wrap items-start gap-x-4">
          <p className="m-0 text-ink-2 tabular-nums">
            {formatCount(rows.length)} {rows.length === 1 ? "account" : "accounts"}
            {complete ? `, ${formatCount(files)} ${files === 1 ? "file" : "files"}, ${formatBytes(bytes)}` : "…"}
          </p>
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
        <p className="m-0 text-ink-2">No account has that name.</p>
      ) : view === "table" ? (
        <LibraryTable rows={shown} cards={cards} now={now} actions={actions} stale={staleLabels} />
      ) : (
        <LibraryCovers
          rows={shown}
          cards={cards}
          stale={staleCounts}
          actions={actions}
          favorites={needle ? undefined : complete ? favorites : null}
        />
      )}

      <RenameDialog folder={actions.renaming} onClose={() => actions.rename(null)} onMessage={setMessage} />
    </>
  );
}

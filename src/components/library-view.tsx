"use client";

import { useEffect, useState, useTransition } from "react";
import { updateAll, updateStale } from "@/app/library/actions";
import { UpdateCheckPanel } from "@/components/update-check-panel";
import { useUpdateCheck } from "@/components/use-update-check";
import { newFilesLabel, staleResults } from "@/lib/update-check";
import type { LibraryRow } from "@/app/library/library-data";
import { useAccountCards } from "@/components/library-cover";
import { LibraryCovers } from "@/components/library-covers";
import { LibraryTable } from "@/components/library-table";
import type { LibraryMessage } from "@/components/library-table";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import { formatCount } from "@/lib/format";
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

export function LibraryView({ rows, now }: { rows: LibraryRow[]; now: number }) {
  const cards = useAccountCards(rows);
  // Null until the saved choice is read after mount, so a remembered table never flashes covers first.
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<LibraryMessage | null>(null);
  const [, startTransition] = useTransition();
  const check = useUpdateCheck(rows);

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

  const view = prefs?.view ?? DEFAULT_PREFS.view;
  const options = view === "table" ? TABLE_SORTS : SORTS;
  const sort = options.find((option) => option.value === prefs?.sort)?.value ?? DEFAULT_PREFS.sort;
  const sorted = [...rows].sort(compare(sort, cards));

  const stale = new Map(staleResults(check.state).map((result) => [result.folder, newFilesLabel(result)]));
  const complete = rows.every((row) => cards[row.entry.folder] !== undefined);
  const files = rows.reduce((total, row) => {
    const card = cards[row.entry.folder];
    return card ? total + card.images + card.videos : total;
  }, 0);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 text-display">Library</h1>
          <p className="m-0 text-small text-ink-2 tabular-nums">
            {formatCount(rows.length)} {rows.length === 1 ? "account" : "accounts"}
            {complete ? `, ${formatCount(files)} ${files === 1 ? "file" : "files"}` : "…"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            loading={check.state.status === "checking"}
            disabled={busy !== null}
            title="Looks for new files without downloading them"
            onClick={() => void check.start().catch(() => setMessage({ tone: "danger", text: "The check couldn't be started." }))}
          >
            Check for updates
          </Button>
          <Button variant="secondary" loading={busy === "*"} disabled={busy !== null} onClick={() => queueUpdates("*", updateAll)}>
            Update all
          </Button>
        </div>
      </div>

      <UpdateCheckPanel
        state={check.state}
        busy={busy !== null}
        updating={busy === "checked"}
        onCancel={() => void check.cancel().catch(() => undefined)}
        onUpdateStale={() => queueUpdates("checked", updateStale)}
      />

      <div className="-mx-4 flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 pb-3 sm:-mx-6 sm:px-6">
        <Segmented
          label="Sort accounts"
          size="sm"
          columns={2}
          value={sort}
          onChange={(value) => choose({ sort: value as SortKey })}
          options={[...options]}
        />
        <Segmented
          label="View as"
          size="sm"
          value={view}
          onChange={(value) => choose({ view: value as View })}
          options={[
            { value: "covers", label: "Covers" },
            { value: "table", label: "Table" },
          ]}
        />
      </div>

      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

      {prefs === null ? null : view === "table" ? (
        <LibraryTable
          rows={sorted}
          cards={cards}
          now={now}
          busy={busy}
          onBusy={setBusy}
          onMessage={setMessage}
          stale={stale}
        />
      ) : (
        <LibraryCovers rows={sorted} cards={cards} stale={stale} />
      )}
    </>
  );
}

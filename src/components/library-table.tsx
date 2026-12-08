"use client";

import Link from "next/link";
import { Fragment, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { pausedAccountList, setAccountPausedAction } from "@/app/actions";
import { moveAccount, updateAccount, updateSelected } from "@/app/library/actions";
import type { LibraryRow } from "@/app/library/library-data";
import { FolderIcon, MoreIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { TextField } from "@/components/ui/text-field";
import { usePresence } from "@/components/use-presence";
import { cn } from "@/lib/cn";
import type { AccountCard } from "@/lib/gallery";
import { formatBytes, formatCount, formatRelative } from "@/lib/format";
import { siteDef } from "@/lib/sites";
import type { SiteId } from "@/lib/spec";
import { notifyRunsChanged } from "@/lib/task-list";
import {
  isUnchangedFolderName,
  moveAccountMessage,
  updateAccountMessage,
  updateAllMessage,
} from "@/lib/update-messages";

export interface LibraryMessage {
  tone: "info" | "danger";
  text: string;
}

type StatusFilter = "all" | "needsUpdate" | "upToDate" | "failed" | "paused";
type SiteFilter = "all" | SiteId;

const MENU_WIDTH = 176;

interface RowAction {
  label: string;
  href?: string;
  onSelect?: () => void;
  disabled?: boolean;
}

/** The overflow menu sits in the top layer: the table's scroll container would clip an absolute panel. */
function RowMenu({ label, actions }: { label: string; actions: RowAction[] }) {
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const open = position !== null;
  const { shown } = usePresence(position, menuRef);

  useEffect(() => {
    if (!open) return;
    const close = () => setPosition(null);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      close();
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  useEffect(() => {
    if (open) menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [open]);

  function toggle() {
    if (open) {
      setPosition(null);
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const height = actions.length * 40 + 8;
    const left = Math.max(8, Math.min(rect.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8));
    const top = rect.bottom + height + 4 > window.innerHeight ? rect.top - height - 4 : rect.bottom + 4;
    setPosition({ top, left });
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
        className="inline-flex size-10 items-center justify-center rounded-sm text-ink hover:bg-sunken"
      >
        <MoreIcon strokeWidth={2.5} className="size-3.5" />
      </button>
      {shown ? (
        <div
          ref={menuRef}
          role="menu"
          aria-label={label}
          style={{ top: shown.top, left: shown.left, width: MENU_WIDTH }}
          className="motion-menu-in fixed z-30 origin-top-right rounded-md border border-line-strong bg-surface py-1"
        >
          {actions.map((action) =>
            action.href ? (
              <Link
                key={action.label}
                href={action.href}
                role="menuitem"
                onClick={() => setPosition(null)}
                className="flex h-10 items-center px-3 text-label text-ink hover:bg-sunken"
              >
                {action.label}
              </Link>
            ) : (
              <button
                key={action.label}
                type="button"
                role="menuitem"
                disabled={action.disabled}
                onClick={() => {
                  setPosition(null);
                  action.onSelect?.();
                }}
                className="flex h-10 w-full items-center px-3 text-left text-label text-ink hover:bg-sunken disabled:cursor-not-allowed disabled:text-ink-3"
              >
                {action.label}
              </button>
            ),
          )}
        </div>
      ) : null}
    </>
  );
}

/** The Library's Table view. Rows arrive sorted; `busy` and the message are shared with the page header. */
export function LibraryTable({
  rows,
  cards,
  now,
  busy,
  onBusy: setBusy,
  onMessage: setMessage,
  stale,
}: {
  rows: LibraryRow[];
  cards: Record<string, AccountCard | null>;
  now: number;
  busy: string | null;
  onBusy: (busy: string | null) => void;
  onMessage: (message: LibraryMessage | null) => void;
  /** Folders the last update check found new files for, with the label to show. */
  stale: ReadonlyMap<string, string>;
}) {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [siteFilter, setSiteFilter] = useState<SiteFilter>("all");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [moveFor, setMoveFor] = useState<string | null>(null);
  const [moveName, setMoveName] = useState("");
  const [moveError, setMoveError] = useState<string | null>(null);
  const [paused, setPaused] = useState<string[] | null>(null);
  const [nowMs, setNowMs] = useState(now);
  const [, startTransition] = useTransition();

  // The scheduler's account pauses live in the settings. One read for the whole table, before the
  // row toggles mean anything.
  useEffect(() => {
    let cancelled = false;
    pausedAccountList()
      .then((list) => {
        if (!cancelled) setPaused(list);
      })
      .catch(() => {
        if (!cancelled) setPaused([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const isPaused = (folder: string) =>
    (paused ?? []).some((name) => name.toLowerCase() === folder.toLowerCase());

  function togglePause(folder: string) {
    const next = !isPaused(folder);
    startTransition(async () => {
      try {
        const result = await setAccountPausedAction({ folder, paused: next });
        if (result.ok) setPaused(result.data);
        else setMessage({ tone: "danger", text: result.error });
      } catch {
        setMessage({ tone: "danger", text: "That account's pause couldn't be changed." });
      }
    });
  }

  // The server's clock is the first frame's clock, so hydration matches; after mount, catch up.
  useEffect(() => {
    setNowMs(Date.now());
  }, [now]);

  const relative = (iso: string) => formatRelative(iso, new Date(nowMs));

  const sitesPresent = useMemo(() => {
    const found = new Set<SiteId>();
    for (const row of rows) {
      if (row.entry.site) found.add(row.entry.site);
    }
    return [...found];
  }, [rows]);

  const staleFolders = useMemo(
    () => rows.filter((row) => !row.entry.upToDate && !isPaused(row.entry.folder)).map((row) => row.entry.folder),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, paused],
  );

  const visible = rows.filter((row) => {
    if (!row.entry.folder.toLowerCase().includes(query.trim().toLowerCase())) return false;
    if (siteFilter !== "all" && row.entry.site !== siteFilter) return false;
    if (statusFilter === "upToDate" && !row.entry.upToDate) return false;
    if (statusFilter === "needsUpdate" && row.entry.upToDate) return false;
    if (statusFilter === "failed" && !row.entry.lastRunFailed) return false;
    if (statusFilter === "paused" && !isPaused(row.entry.folder)) return false;
    return true;
  });

  const visibleFolders = visible.map((row) => row.entry.folder);
  const allVisibleSelected =
    visibleFolders.length > 0 && visibleFolders.every((folder) => selected.has(folder));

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
      if (allVisibleSelected) {
        for (const folder of visibleFolders) next.delete(folder);
      } else {
        for (const folder of visibleFolders) next.add(folder);
      }
      return next;
    });
  }

  function update(folder: string) {
    setBusy(folder);
    setMessage(null);
    startTransition(async () => {
      try {
        const result = await updateAccount(folder);
        if (result.ok) notifyRunsChanged();
        setMessage(
          result.ok
            ? updateAccountMessage(folder, result.data)
            : { tone: "danger", text: result.error },
        );
      } catch {
        setMessage({ tone: "danger", text: "The update couldn't be started." });
      } finally {
        setBusy(null);
      }
    });
  }

  function updateSubset(folders: string[], key: string) {
    setBusy(key);
    setMessage(null);
    startTransition(async () => {
      try {
        const result = await updateSelected(folders);
        if (result.ok && result.data.started > 0) notifyRunsChanged();
        if (result.ok && key === "selected") setSelected(new Set());
        setMessage(
          result.ok
            ? updateAllMessage(result.data)
            : { tone: "danger", text: result.error },
        );
      } catch {
        setMessage({ tone: "danger", text: "The updates couldn't be started." });
      } finally {
        setBusy(null);
      }
    });
  }

  function openFolder(folder: string) {
    // A failed open is not worth a message here, but it must not become an unhandled rejection.
    void fetch("/api/open-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folder }),
    }).catch(() => undefined);
  }

  function startMove(folder: string) {
    setMoveFor(folder);
    setMoveName(folder);
    setMoveError(null);
  }

  function cancelMove() {
    setMoveFor(null);
    setMoveError(null);
  }

  function submitMove(folder: string) {
    const target = moveName.trim();
    // The server re-checks everything; these two only save a round trip.
    if (target === "") {
      setMoveError("Enter a folder name.");
      return;
    }
    if (isUnchangedFolderName(folder, target)) {
      setMoveError("That's already this folder's name.");
      return;
    }
    setBusy(`move:${folder}`);
    setMoveError(null);
    startTransition(async () => {
      try {
        const result = await moveAccount(folder, target);
        if (result.ok) {
          setMoveFor(null);
          setMessage(moveAccountMessage(folder, result.data.folder));
        } else {
          setMoveError(result.error);
        }
      } catch {
        setMoveError("The folder couldn't be moved.");
      } finally {
        setBusy(null);
      }
    });
  }

  /** The rename form, shown inline under the row it belongs to, sharing one draft state. */
  function moveEditor(folder: string) {
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submitMove(folder);
        }}
        onReset={(event) => {
          event.preventDefault();
          cancelMove();
        }}
        className="flex flex-wrap items-end gap-3 py-1"
      >
        <TextField
          label="New folder name"
          className="w-full sm:w-72"
          mono
          value={moveName}
          error={moveError ?? undefined}
          hint={
            moveError
              ? undefined
              : "Files and the download archive move with it, so nothing re-downloads."
          }
          disabled={busy !== null}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setMoveName(event.target.value)}
        />
        <Button
          type="submit"
          size="sm"
          loading={busy === `move:${folder}`}
          disabled={busy !== null}
        >
          Move
        </Button>
        <Button type="reset" size="sm" variant="ghost" disabled={busy !== null}>
          Cancel
        </Button>
      </form>
    );
  }

  const selectedCount = selected.size;
  // After a check, its own "Update stale" button knows more than the run history does.
  const someStale = stale.size === 0 && staleFolders.length > 0 && staleFolders.length < rows.length;
  /** "…" while the folder is being read, a dash if it couldn't be. */
  const stat = (folder: string, read: (card: AccountCard) => string) => {
    const card = cards[folder];
    return card ? read(card) : card === null ? "—" : "…";
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end gap-4">
        <TextField
          label="Search"
          className="w-full sm:w-64"
          placeholder="username"
          mono
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Segmented
          label="Filter"
          size="sm"
          value={statusFilter}
          onChange={(value) => setStatusFilter(value as StatusFilter)}
          options={[
            { value: "all", label: "All" },
            { value: "needsUpdate", label: "Needs update" },
            { value: "upToDate", label: "Up to date" },
            { value: "failed", label: "Failed" },
            { value: "paused", label: "Paused" },
          ]}
        />
        {sitesPresent.length > 1 ? (
          <Segmented
            label="Site"
            size="sm"
            value={siteFilter}
            onChange={(value) => setSiteFilter(value as SiteFilter)}
            options={[
              { value: "all", label: "All sites" },
              ...sitesPresent.map((site) => ({ value: site, label: siteDef(site).label })),
            ]}
          />
        ) : null}
        {selectedCount > 0 || someStale ? (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {selectedCount > 0 ? (
              <>
                <Button
                  variant="primary"
                  loading={busy === "selected"}
                  disabled={busy !== null}
                  onClick={() => updateSubset([...selected], "selected")}
                >
                  Update selected ({formatCount(selectedCount)})
                </Button>
                <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => setSelected(new Set())}>
                  Clear
                </Button>
              </>
            ) : (
              <Button
                variant="secondary"
                loading={busy === "stale"}
                disabled={busy !== null}
                onClick={() => updateSubset(staleFolders, "stale")}
              >
                Update stale ({formatCount(staleFolders.length)})
              </Button>
            )}
          </div>
        ) : null}
      </div>

      {visible.length === 0 ? (
        <p className="text-body text-ink-2">No accounts match these filters.</p>
      ) : null}

      {/* Below md the table cannot show every column, so each account becomes a stacked row. */}
      <div className="md:hidden">
        {visible.map(({ entry }) => {
          const checked = selected.has(entry.folder);
          return (
            <div key={entry.folder} className="flex flex-col gap-2 border-b border-line py-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <input
                    type="checkbox"
                    aria-label={`Select ${entry.folder}`}
                    checked={checked}
                    onChange={() => toggleSelected(entry.folder)}
                    className="size-4 accent-ink"
                  />
                  <Link href={`/library/${encodeURIComponent(entry.folder)}`} className="truncate font-mono text-code underline decoration-line-strong underline-offset-4 hover:text-ink-2">{entry.folder}</Link>
                  {entry.site ? (
                    <span className="rounded-sm border border-line px-1.5 py-0.5 text-small text-ink-2">
                      {siteDef(entry.site).label}
                    </span>
                  ) : null}
                </div>
                <RowMenu
                  label={`Actions for ${entry.folder}`}
                  actions={[
                    {
                      label: isPaused(entry.folder) ? "Resume updates" : "Pause updates",
                      disabled: busy !== null || paused === null,
                      onSelect: () => togglePause(entry.folder),
                    },
                    { label: "Update", disabled: busy !== null, onSelect: () => update(entry.folder) },
                    { label: "Open folder", onSelect: () => openFolder(entry.folder) },
                    { label: "Move", disabled: busy !== null, onSelect: () => startMove(entry.folder) },
                    {
                      label: "Use as new run",
                      href: `/?account=${encodeURIComponent(entry.folder)}`,
                    },
                  ]}
                />
              </div>
              <dl className="m-0 grid grid-cols-3 gap-2">
                <div>
                  <dt className="text-small text-ink-2">Images</dt>
                  <dd className={cn("m-0 text-label tabular-nums", !cards[entry.folder] && "text-ink-3")}>
                    {stat(entry.folder, (card) => formatCount(card.images))}
                  </dd>
                </div>
                <div>
                  <dt className="text-small text-ink-2">Videos</dt>
                  <dd className={cn("m-0 text-label tabular-nums", !cards[entry.folder] && "text-ink-3")}>
                    {stat(entry.folder, (card) => formatCount(card.videos))}
                  </dd>
                </div>
                <div>
                  <dt className="text-small text-ink-2">Size</dt>
                  <dd className={cn("m-0 text-label tabular-nums", !cards[entry.folder] && "text-ink-3")}>
                    {stat(entry.folder, (card) => formatBytes(card.bytes))}
                  </dd>
                </div>
              </dl>
              {moveFor === entry.folder ? moveEditor(entry.folder) : null}
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-small text-ink-2">
                {stale.has(entry.folder) ? (
                  <span className="font-semibold text-ink">{stale.get(entry.folder)}</span>
                ) : entry.upToDate ? (
                  <span className="inline-flex items-center gap-1 text-ink">
                    <span aria-hidden="true">✓</span> Up to date
                  </span>
                ) : entry.lastRunFailed ? (
                  <span className="text-danger">Last run failed</span>
                ) : null}
                <span>{entry.lastRunAt ? `Last run ${relative(entry.lastRunAt)}` : "No runs yet"}</span>
                {isPaused(entry.folder) ? <span>Updates paused</span> : null}
                {busy === entry.folder ? <span className="text-warn">Starting…</span> : null}
              </div>
            </div>
          );
        })}
      </div>

      {visible.length > 0 ? (
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[680px] border-collapse text-left">
          <thead>
            <tr className="border-b border-line-strong text-small text-ink-2">
              <th className="w-8 py-2 pr-2 font-medium">
                <input
                  type="checkbox"
                  aria-label="Select all visible accounts"
                  checked={allVisibleSelected}
                  onChange={toggleSelectAllVisible}
                  className="size-4 accent-ink"
                />
              </th>
              <th className="py-2 pr-4 font-medium">Account</th>
              <th className="py-2 pr-4 text-right font-medium">Images</th>
              <th className="py-2 pr-4 text-right font-medium">Videos</th>
              <th className="py-2 pr-4 text-right font-medium">Size</th>
              <th className="py-2 pr-4 font-medium">Last run</th>
              <th className="py-2 font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map(({ entry }) => {
              const checked = selected.has(entry.folder);
              return (
                <Fragment key={entry.folder}>
                  <tr className="border-b border-line">
                    <td className="py-3 pr-2">
                      <input
                        type="checkbox"
                        aria-label={`Select ${entry.folder}`}
                        checked={checked}
                        onChange={() => toggleSelected(entry.folder)}
                        className="size-4 accent-ink"
                      />
                    </td>
                    <td className="py-3 pr-4">
                      <span className="inline-flex items-center gap-2">
                        <Link href={`/library/${encodeURIComponent(entry.folder)}`} className="font-mono text-code underline decoration-line-strong underline-offset-4 hover:text-ink-2">{entry.folder}</Link>
                        {entry.site ? (
                          <span className="rounded-sm border border-line px-1.5 py-0.5 text-small text-ink-2">
                            {siteDef(entry.site).label}
                          </span>
                        ) : null}
                      </span>
                    </td>
                    <td className={cn("py-3 pr-4 text-right text-label tabular-nums", !cards[entry.folder] && "text-ink-3")}>
                      {stat(entry.folder, (card) => formatCount(card.images))}
                    </td>
                    <td className={cn("py-3 pr-4 text-right text-label tabular-nums", !cards[entry.folder] && "text-ink-3")}>
                      {stat(entry.folder, (card) => formatCount(card.videos))}
                    </td>
                    <td className={cn("py-3 pr-4 text-right text-label whitespace-nowrap tabular-nums", !cards[entry.folder] && "text-ink-3")}>
                      {stat(entry.folder, (card) => formatBytes(card.bytes))}
                    </td>
                    <td className="py-3 pr-4 text-small text-ink-2">
                      {stale.has(entry.folder) ? (
                        <span className="font-semibold text-ink">{stale.get(entry.folder)}</span>
                      ) : entry.upToDate ? (
                        <>
                          <span className="inline-flex items-center gap-1 text-ink">
                            <span aria-hidden="true">✓</span> Up to date
                          </span>
                          {entry.lastRunAt ? <span> · {relative(entry.lastRunAt)}</span> : null}
                        </>
                      ) : entry.lastRunFailed ? (
                        <>
                          <span className="text-danger">Failed</span>
                          {entry.lastRunAt ? <span> · {relative(entry.lastRunAt)}</span> : null}
                        </>
                      ) : entry.lastRunAt ? (
                        relative(entry.lastRunAt)
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="py-3">
                      <div className="flex justify-end gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Automatic updates for ${entry.folder}`}
                          aria-pressed={isPaused(entry.folder)}
                          disabled={paused === null || busy !== null}
                          onClick={() => togglePause(entry.folder)}
                        >
                          {isPaused(entry.folder) ? "Paused" : "Pause"}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={busy === entry.folder}
                          disabled={busy !== null}
                          onClick={() => update(entry.folder)}
                        >
                          Update
                        </Button>
                        <Button size="sm" variant="ghost" title="Open folder" onClick={() => openFolder(entry.folder)}>
                          <FolderIcon />
                          {/* The sidebar leaves too little room for the words until the window is wide. */}
                          <span className="lg:max-xl:sr-only">Open folder</span>
                        </Button>
                        <RowMenu
                          label={`More actions for ${entry.folder}`}
                          actions={[
                            {
                              label: "Move",
                              disabled: busy !== null,
                              onSelect: () => startMove(entry.folder),
                            },
                            {
                              label: "Use as new run",
                              href: `/?account=${encodeURIComponent(entry.folder)}`,
                            },
                          ]}
                        />
                      </div>
                    </td>
                  </tr>
                  {moveFor === entry.folder ? (
                    <tr>
                      <td colSpan={7} className="border-b border-line bg-sunken px-4 py-2">
                        {moveEditor(entry.folder)}
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      ) : null}
    </div>
  );
}

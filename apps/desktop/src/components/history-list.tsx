"use client";

import { SiteTag } from "@/components/site-tag";
import { albumName, isAlbumNamed } from "@grabberx/shared/lib/album-name";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { clearHistoryAction, retryFailedRunsAction } from "@/app/actions";
import type { LibraryRow } from "@/app/library/library-data";
import { useLibraryAccounts } from "@/components/download/use-library-accounts";
import type { LibraryAccount } from "@/components/download/use-library-accounts";
import { CoverPicture } from "@/components/library-cover";
import { InLook } from "@/components/look-provider";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/shadcn/empty";
import { ClockIcon } from "@/components/icons";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { SearchField } from "@/components/ui/search-field";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/cn";
import { formatCount } from "@grabberx/shared/lib/format";
import { CLEAR_HISTORY_BODY, clearedText, dayGroupOf, momentLabel, runSummary, timeLabel } from "@grabberx/shared/lib/history-groups";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import type { Run } from "@grabberx/shared/lib/spec";
import { notifyRunsChanged } from "@/lib/task-list";

/** What a row shows. The steps' command lines stay on the server: History is re-sent while a run goes. */
export type HistoryRun = Omit<Run, "steps" | "progress">;

const PAGE_SIZE = 50;

type StatusFilter = "all" | "done" | "failed" | "auth" | "stopped";

function RunRow({
  run,
  account,
  now,
  current,
}: {
  run: HistoryRun;
  account?: LibraryAccount;
  now: number;
  current: boolean;
}) {
  const summary = runSummary(run);
  const album = account ?? { folder: folderNameFor(run.spec) };
  const at = run.startedAt ? new Date(run.startedAt) : null;
  return (
    <Link
      href={`/history/${run.id}`}
      aria-current={current ? "true" : undefined}
      className={cn(
        "flex items-center gap-2.5 rounded-md px-2.5 py-2",
        current ? "md:bg-primary md:text-on-primary" : "hover:bg-fill",
      )}
    >
      <span aria-hidden="true" className="relative size-9.5 flex-none overflow-hidden rounded-sm bg-sunken">
        {account?.cover ? <CoverPicture account={account.folder} item={account.cover} size={240} /> : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5 font-medium">
          <span className="min-w-0 truncate">{albumName(album)}</span>
          <SiteTag album={album} onAccent={current} />
        </span>
        <span
          className={cn(
            "block truncate text-small",
            summary.tone === "danger" ? "text-danger" : "text-ink-2",
            current && "md:text-inherit",
          )}
        >
          {summary.text}
        </span>
      </span>
      {at ? (
        <time
          dateTime={run.startedAt}
          title={momentLabel(at, new Date(now))}
          className={cn("flex-none self-start text-small text-ink-2 tabular-nums", current && "md:text-inherit")}
          suppressHydrationWarning
        >
          {timeLabel(at, new Date(now))}
        </time>
      ) : null}
    </Link>
  );
}

export function HistoryList({ runs, rows, now }: { runs: HistoryRun[]; rows: LibraryRow[]; now: number }) {
  const router = useRouter();
  const pathname = usePathname();
  const accounts = useLibraryAccounts(rows);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [confirmClear, setConfirmClear] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "danger"; text: string } | null>(null);
  const [busy, startTransition] = useTransition();
  const [limit, setLimit] = useState(PAGE_SIZE);

  const needle = query.trim().toLowerCase();
  const accountOf = new Map(accounts.map((account) => [account.folder.toLowerCase(), account]));
  const albumOf = (folder: string) => accountOf.get(folder.toLowerCase()) ?? { folder };
  const visible = runs.filter((run) => {
    const matchesStatus =
      status === "all" ||
      (status === "auth" ? run.status === "failed" && run.errorKind === "auth" : run.status === status);
    return matchesStatus && isAlbumNamed(albumOf(folderNameFor(run.spec)), needle);
  });

  const shown = visible.slice(0, limit);
  const failedVisible = visible.filter((run) => run.status === "failed");
  const failedUniqueAccounts = new Set(failedVisible.map((run) => folderNameFor(run.spec).toLowerCase())).size;
  const hasFinished = runs.some((run) => !isActiveStatus(run.status));
  const hasAuthFailures = runs.some((run) => run.status === "failed" && run.errorKind === "auth");
  // Without an id in the address the newest run is the one on the right.
  const detail = pathname.startsWith("/history/") ? decodeURIComponent(pathname.slice("/history/".length)) : null;
  const selected = detail ?? runs[0]?.id;

  const groups: Array<{ title: string; runs: HistoryRun[] }> = [];
  for (const run of shown) {
    const title = run.startedAt ? dayGroupOf(new Date(run.startedAt), new Date(now)) : "Waiting";
    const last = groups[groups.length - 1];
    if (last?.title === title) last.runs.push(run);
    else groups.push({ title, runs: [run] });
  }

  function retryFailed() {
    setMessage(null);
    const ids = failedVisible.map((run) => run.id);
    startTransition(async () => {
      const result = await retryFailedRunsAction(ids);
      if (result.ok) {
        if (result.data.started > 0) notifyRunsChanged();
        const skippedNote = result.data.skipped > 0 ? ` (${result.data.skipped} already active or skipped)` : "";
        setMessage({
          tone: "info",
          text:
            result.data.started === 0
              ? `No failed accounts needed queuing${skippedNote}.`
              : `Queued ${formatCount(result.data.started)} failed ${result.data.started === 1 ? "account" : "accounts"} for retry${skippedNote}.`,
        });
      } else {
        setMessage({ tone: "danger", text: result.error });
      }
    });
  }

  function clearHistory() {
    setMessage(null);
    startTransition(async () => {
      const result = await clearHistoryAction();
      setConfirmClear(false);
      if (result.ok) {
        setMessage({
          tone: "info",
          text: clearedText(result.data),
        });
        router.push("/history");
        router.refresh();
      } else {
        setMessage({ tone: "danger", text: result.error });
      }
    });
  }

  return (
    <div
      data-history-list
      className={cn(
        "flex flex-col border-line md:sticky md:top-0 md:h-dvh md:w-80 md:flex-none md:border-r",
        detail !== null && "max-md:hidden",
      )}
    >
      <div className="flex flex-col gap-2.5 px-4 pt-6 pb-2.5">
        <h1 className="m-0 text-display">History</h1>
        {runs.length > 0 ? (
          <>
            <SearchField label="Find an account" value={query} onChange={setQuery} className="w-full" />
            <Segmented
              label="Status"
              size="sm"
              className="w-full [&>[role=radio]]:flex-1 [&>[role=radio]]:px-1.5"
              value={status}
              onChange={(value) => setStatus(value as StatusFilter)}
              options={[
                { value: "all", label: "All" },
                { value: "done", label: "Done" },
                { value: "failed", label: "Failed" },
                ...(hasAuthFailures ? [{ value: "auth", label: "Sign-in" }] : []),
                { value: "stopped", label: "Stopped" },
              ]}
            />
          </>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 px-2 pb-3 md:overflow-y-auto md:[scrollbar-gutter:stable]">
        {runs.length === 0 ? (
          <InLook
            classic={<p className="m-0 px-2 text-ink-2">No runs yet. Finished runs and their logs show up here.</p>}
            shadcn={
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <ClockIcon />
                  </EmptyMedia>
                  <EmptyTitle>No runs yet</EmptyTitle>
                  <EmptyDescription>Finished runs and their logs show up here.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            }
          />
        ) : visible.length === 0 ? (
          <p className="m-0 px-2 text-ink-2">No runs match these filters.</p>
        ) : (
          groups.map((group) => (
            <section key={group.title} aria-label={group.title}>
              <h2 className="m-0 px-2.5 pt-3 pb-1 text-small font-semibold text-ink-2">{group.title}</h2>
              {group.runs.map((run) => (
                <RunRow
                  key={run.id}
                  run={run}
                  account={accountOf.get(folderNameFor(run.spec).toLowerCase())}
                  now={now}
                  current={run.id === selected}
                />
              ))}
            </section>
          ))
        )}
        {visible.length > shown.length ? (
          <Button size="sm" className="mx-auto mt-3 flex" onClick={() => setLimit(limit + PAGE_SIZE)}>
            Show more ({formatCount(visible.length - shown.length)} older)
          </Button>
        ) : null}
      </div>

      {failedUniqueAccounts > 0 || hasFinished || message ? (
        <div data-history-foot className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5">
          {/* Down here the answer takes room from the end of the list; above it, it pushed every run down. */}
          {message ? (
            <Notice tone={message.tone} className="w-full">
              {message.text}
            </Notice>
          ) : null}
          {failedUniqueAccounts > 0 ? (
            <Button size="sm" loading={busy && !confirmClear} disabled={busy} onClick={retryFailed}>
              Retry failed ({formatCount(failedUniqueAccounts)})
            </Button>
          ) : null}
          {hasFinished ? (
            <Button size="sm" variant="plain" className="ml-auto" disabled={busy} onClick={() => setConfirmClear(true)}>
              Clear history
            </Button>
          ) : null}
        </div>
      ) : null}

      <Alert
        open={confirmClear}
        title="Clear history?"
        confirmLabel="Clear"
        busy={busy}
        onCancel={() => setConfirmClear(false)}
        onConfirm={clearHistory}
      >
        {CLEAR_HISTORY_BODY}
      </Alert>
    </div>
  );
}

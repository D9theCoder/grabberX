"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import type { ReactNode } from "react";
import { stopRun } from "@/app/actions";
import { ArrivalGrid, useArrivals } from "@/components/download/arrivals";
import type { LibraryAccount } from "@/components/download/use-library-accounts";
import { DownloadCircleIcon } from "@/components/icons";
import { CoverPicture } from "@/components/library-cover";
import { RunProgressView } from "@/components/run-progress";
import type { RunStreamState } from "@/components/run-stream-reducer";
import { Button, buttonClass, Spinner } from "@/components/ui/button";
import { LogView } from "@/components/ui/log-view";
import { Notice } from "@/components/ui/notice";
import { useNow } from "@/components/use-now";
import { cn } from "@/lib/cn";
import { formatCount, formatElapsed, truncateMiddle } from "@grabberx/shared/lib/format";
import { endMessage, isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import type { Run, Counts } from "@grabberx/shared/lib/spec";
import { notifyRunsChanged } from "@/lib/task-list";

const STICK_THRESHOLD_PX = 24;

interface RunViewProps {
  runId: string;
  stream: RunStreamState;
  accounts: readonly LibraryAccount[];
  galleryDlPath: string;
  queuedNote: string | null;
  error: string | null;
  notice?: ReactNode;
  runAgainPending: boolean;
  onRunAgain: () => void;
  onNew: () => void;
}

function headline(run: Run, folder: string, counts: Counts): string {
  const preview = run.spec.simulate === true;
  switch (run.status) {
    case "queued":
      return `${folder} is queued`;
    case "running":
      return preview ? `Previewing ${folder}` : `Downloading ${folder}`;
    case "stopping":
      return `Stopping ${folder}`;
    case "done":
      if (preview) return `Preview of ${folder}`;
      if (counts.saved === 0) return `${folder} is up to date`;
      return `${formatCount(counts.saved)} ${counts.saved === 1 ? "file" : "files"} saved`;
    case "stopped":
      return preview ? "Preview stopped" : "Download stopped";
    case "failed":
      return preview ? "Preview failed" : "Download failed";
    case "interrupted":
      return "Download interrupted";
  }
}

function formatCountdown(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

function Count({ value, label, danger }: { value: number; label: string; danger?: boolean }) {
  return (
    <span className={cn(danger && "text-danger")}>
      <span className={cn("font-semibold", !danger && "text-ink")}>{formatCount(value)}</span> {label}
    </span>
  );
}

/** The Download page while a run is on screen: what it is doing, and the pictures as they land. */
export function RunView(props: RunViewProps) {
  const { runId, stream, accounts, galleryDlPath } = props;
  const { counts, currentFile, lines, wait, progress } = stream;
  const run = stream.run?.id === runId ? stream.run : undefined;
  const active = run ? isActiveStatus(run.status) : false;
  const now = useNow(active || Boolean(wait));
  const [logChoice, setLogChoice] = useState<boolean | null>(null);
  // A run watched while active keeps the room its live lines took, so the buttons do not jump up as it ends.
  const [watched, setWatched] = useState(false);
  if (active && !watched) setWatched(true);
  const [stopping, startStop] = useTransition();
  const [folderError, setFolderError] = useState<string | null>(null);
  const logRef = useRef<HTMLPreElement>(null);
  const stickToBottom = useRef(true);
  const arrived = useArrivals(run && !run.spec.simulate && run.startedAt ? runId : null, active);

  // A failure's message points at the log, so the log is already open.
  const logOpen = logChoice ?? run?.status === "failed";

  useEffect(() => {
    const element = logRef.current;
    if (element && stickToBottom.current) element.scrollTop = element.scrollHeight;
  }, [lines, logOpen]);

  if (!run) {
    return (
      <section aria-label="Current run" aria-busy="true" className="flex justify-center py-24 text-ink-2">
        <Spinner />
      </section>
    );
  }

  const folder = folderNameFor(run.spec);
  const account = accounts.find((entry) => entry.folder.toLowerCase() === folder.toLowerCase());
  const cover = account?.cover ?? arrived?.items[0];
  const coverFolder = account?.cover ? account.folder : (arrived?.folder ?? folder);
  const startedAt = run.startedAt ? Date.parse(run.startedAt) : 0;
  const endedAt = run.endedAt ? Date.parse(run.endedAt) : now;
  const elapsed = startedAt && endedAt ? Math.max(0, endedAt - startedAt) : 0;
  const waitSeconds = wait && now ? Math.max(0, Math.ceil((wait.until - now) / 1000)) : 0;
  const outcome = endMessage(run, galleryDlPath);
  const multiStep = run.steps.length > 1;
  const stepLabel = run.steps[run.stepIndex]?.label;
  const announcement = [
    `${run.status}`,
    multiStep && stepLabel ? `step ${run.stepIndex + 1} of ${run.steps.length}, ${stepLabel}` : "",
    wait ? "rate limited, waiting" : "",
  ]
    .filter(Boolean)
    .join(", ");

  let detail: string;
  if (run.status === "queued") detail = props.queuedNote ?? "It starts when the download before it finishes.";
  else if (active) detail = "You can leave this page. The download carries on.";
  else if (outcome) detail = outcome.text;
  else if (run.spec.simulate) detail = "Nothing was downloaded.";
  else detail = startedAt ? `${folder}, in ${formatElapsed(elapsed)}` : folder;

  function onLogScroll() {
    const element = logRef.current;
    if (!element) return;
    stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < STICK_THRESHOLD_PX;
  }

  async function openFolder() {
    setFolderError(null);
    try {
      const response = await fetch("/api/open-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folder }),
      });
      const result = (await response.json()) as { ok: boolean; error?: string };
      if (!result.ok) setFolderError(result.error ?? "Couldn't open the folder.");
    } catch {
      setFolderError("Couldn't open the folder.");
    }
  }

  return (
    <>
      <section aria-label="Current run" className="mx-auto flex w-full max-w-130 flex-col items-center text-center">
        <div aria-live="polite" className="sr-only">
          {announcement}
        </div>

        <div className="relative size-26 overflow-hidden rounded-[22px] bg-sunken shadow-lift">
          {cover ? (
            <CoverPicture account={coverFolder} item={cover} size={240} />
          ) : (
            <DownloadCircleIcon className="absolute inset-0 m-auto size-9 text-ink-3" />
          )}
        </div>

        <h1 className="m-0 mt-6 text-display break-words">{headline(run, folder, counts)}</h1>
        <p
          role={outcome?.tone === "danger" ? "alert" : undefined}
          className={cn("m-0 mt-1.5 text-[15px] text-balance", outcome?.tone === "danger" ? "text-danger" : "text-ink-2")}
        >
          {detail}
        </p>

        <p className="m-0 mt-4 flex flex-wrap justify-center gap-x-5 text-small text-ink-2 tabular-nums">
          <Count value={counts.saved} label="saved" />
          <Count value={counts.skipped} label="skipped" />
          <Count value={counts.failed} label="failed" danger={counts.failed > 0} />
        </p>

        {/* Progress, the step and the file name each arrive on their own, so their room is kept from the start. */}
        <div className={cn("w-full min-w-0", watched && "min-h-28")}>
          {progress ? (
            <div className="mt-4 w-full text-left">
              <RunProgressView progress={progress} active={active} completed={run.status === "done"} />
            </div>
          ) : null}
          {active && (multiStep || currentFile) ? (
            <div className="mt-3 w-full min-w-0 text-small text-ink-2">
              {multiStep && stepLabel ? (
                <p className="m-0">
                  Step {run.stepIndex + 1} of {run.steps.length}: {stepLabel}
                </p>
              ) : null}
              {currentFile ? (
                <p title={currentFile} className="m-0 truncate font-mono text-code">
                  {truncateMiddle(currentFile, 56)}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {active ? (
            <>
              <Button
                loading={stopping || run.status === "stopping"}
                onClick={() =>
                  startStop(async () => {
                    await stopRun(run.id);
                    notifyRunsChanged();
                  })
                }
              >
                Stop
              </Button>
              <Button variant="plain" onClick={props.onNew}>
                New download
              </Button>
            </>
          ) : (
            <>
              <Button variant="primary" onClick={props.onNew}>
                New download
              </Button>
              {account ? (
                <Link href={`/library/${encodeURIComponent(account.folder)}`} className={buttonClass("secondary")}>
                  Show in Library
                </Link>
              ) : null}
              <Button onClick={openFolder}>Open folder</Button>
              <Button loading={props.runAgainPending} onClick={props.onRunAgain}>
                Run again
              </Button>
            </>
          )}
        </div>

        {wait && active ? (
          <Notice tone="warning" className="mt-4 text-left tabular-nums">
            Rate limited · retrying in {formatCountdown(waitSeconds)}
            {wait.of > 0 ? ` (${wait.attempt} of ${wait.of})` : ""}
          </Notice>
        ) : null}
        {props.notice ? <div className="mt-4 text-left">{props.notice}</div> : null}
        {props.error ? (
          <Notice tone="danger" className="mt-4 text-left">
            {props.error}
          </Notice>
        ) : null}
        {folderError ? (
          <Notice tone="danger" className="mt-4 text-left">
            {folderError}
          </Notice>
        ) : null}

        {lines.length > 0 ? (
          <div className="mt-4 flex w-full flex-col items-center gap-2">
            <button
              type="button"
              aria-expanded={logOpen}
              onClick={() => {
                stickToBottom.current = true;
                setLogChoice(!logOpen);
              }}
              className="text-small text-accent hover:underline"
            >
              {logOpen ? "Hide log" : "Show log"}
            </button>
            {logOpen ? (
              <LogView ref={logRef} lines={lines} maxHeight={280} onScroll={onLogScroll} className="w-full text-left" />
            ) : null}
          </div>
        ) : null}
      </section>
      {arrived && arrived.items.length > 0 ? <ArrivalGrid arrived={arrived} /> : null}
    </>
  );
}

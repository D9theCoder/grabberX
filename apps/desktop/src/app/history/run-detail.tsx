import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { DeleteRunButton, LogActions, OpenFolderButton } from "@/components/history-detail-actions";
import { AlertIcon, ChevronIcon } from "@/components/icons";
import { CoverPicture } from "@/components/library-cover";
import { RunAgainButton } from "@/components/run-again-button";
import { CommandBlock } from "@/components/ui/command-block";
import { Group, Row } from "@/components/ui/group";
import { LogView } from "@/components/ui/log-view";
import { Notice } from "@/components/ui/notice";
import { formatCommand } from "@grabberx/shared/lib/command";
import { MEDIA_LABELS } from "@grabberx/shared/lib/form-helpers";
import { formatCount, formatElapsed } from "@grabberx/shared/lib/format";
import { maskSecrets } from "@/lib/mask";
import { endMessage, isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { settingsRows } from "@/lib/run-settings";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import { cutoffSiteOf, isDateCutoff } from "@grabberx/shared/lib/twitter-id";
import { getAccountCard } from "@/server/gallery-media";
import { getRunLive } from "@/server/history";
import { getSettings, isValidRunId, readLogTail } from "@/server/store";

/** One DOM node per line: a 50k-line log would freeze the tab, so only the tail is rendered. */
const LOG_LINES_SHOWN = 2000;

function Fold({ title, open, children }: { title: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="group">
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 font-medium [&::-webkit-details-marker]:hidden">
        <ChevronIcon strokeWidth={2} className="size-3 flex-none transition-transform duration-220 ease-slide group-open:rotate-90" />
        {title}
      </summary>
      <div className="flex flex-col gap-2 pt-1 pb-2">{children}</div>
    </details>
  );
}

export async function RunDetail({ id }: { id: string }) {
  if (!isValidRunId(id)) notFound();
  const [run, settings, tail] = await Promise.all([getRunLive(id), getSettings(), readLogTail(id)]);
  if (!run) notFound();

  const folder = folderNameFor(run.spec);
  // A run that never saved a file has no folder; it just has no picture.
  const card = await getAccountCard(folder, run.spec.site).catch(() => null);
  const cover = card?.covers[0];
  const outcome = endMessage(run, settings.galleryDlPath);
  const active = isActiveStatus(run.status);
  const allLines = tail.text.split(/\r?\n/).filter(Boolean);
  const shown = allLines.slice(-LOG_LINES_SHOWN);
  const lines = shown.length > 0 ? maskSecrets(shown.join("\n")).split("\n") : [];
  const logPath = `.gather/runs/${run.id}.log`;
  const note =
    tail.truncated || lines.length < allLines.length
      ? `Showing the last ${lines.length} lines of this log. The full log is in ${logPath}.`
      : null;
  const unavailable = tail.truncated
    ? `The end of this log is one line that is too long to show here. The full log is in ${logPath}.`
    : "This run has no log yet.";
  const started = run.startedAt
    ? new Date(run.startedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    : "Waiting to start";
  const elapsed = run.startedAt && run.endedAt ? formatElapsed(Date.parse(run.endedAt) - Date.parse(run.startedAt)) : null;

  return (
    <article className="mx-auto flex w-full max-w-134 flex-col gap-4 px-5 py-8">
      <header className="flex items-center gap-4">
        <span aria-hidden="true" className="relative size-17 flex-none overflow-hidden rounded-lg bg-sunken">
          {cover ? <CoverPicture account={folder} item={cover} size={240} /> : null}
        </span>
        <div className="min-w-0">
          <h2 className="m-0 text-[22px] leading-7 font-bold tracking-tight break-all">{folder}</h2>
          <p className="m-0 text-ink-2 tabular-nums">
            {started}
            {elapsed ? `, took ${elapsed}` : ""}
            {active ? ", still running" : ""}
          </p>
        </div>
      </header>

      {outcome?.tone === "danger" ? (
        <div role="alert" className="flex items-start gap-3 rounded-lg bg-danger/10 px-3.5 py-3">
          <AlertIcon className="mt-0.5 size-4.5 flex-none text-danger" />
          <p className="m-0">{outcome.text}</p>
        </div>
      ) : outcome ? (
        <Notice tone="info">{outcome.text}</Notice>
      ) : null}

      <Group>
        <Row label="Saved">
          <span className="text-ink-2 tabular-nums">{formatCount(run.counts.saved)}</span>
        </Row>
        <Row label="Already in library">
          <span className="text-ink-2 tabular-nums">{formatCount(run.counts.skipped)}</span>
        </Row>
        <Row label="Failed">
          <span className={run.counts.failed > 0 ? "text-danger tabular-nums" : "text-ink-2 tabular-nums"}>
            {formatCount(run.counts.failed)}
          </span>
        </Row>
        <Row label="Media">
          <span className="text-ink-2">
            {MEDIA_LABELS[run.spec.media]}
            {run.spec.postId ? ", one post" : ""}
            {run.spec.simulate ? ", preview" : ""}
          </span>
        </Row>
        <Row label="Started by">
          <span className="text-ink-2">{run.scheduled ? "Automatic updates" : run.phone ? "Your phone, by itself" : run.remote ? "A phone" : "You"}</span>
        </Row>
      </Group>

      <div>
        <Fold title="Settings used">
          <dl className="m-0 grid grid-cols-[minmax(0,168px)_minmax(0,1fr)] gap-x-4 gap-y-1">
            {settingsRows(run).map(([term, value]) => (
              <div key={term} className="contents">
                <dt className="text-ink-2">{term}</dt>
                <dd className="m-0 break-words">{value}</dd>
              </div>
            ))}
          </dl>
        </Fold>
        {run.steps.length > 0 ? (
          <Fold title="Command">
            <CommandBlock steps={run.steps.map((step) => ({ label: step.label, command: maskSecrets(formatCommand(step.argv)) }))} />
          </Fold>
        ) : null}
        <Fold title="Log" open={run.status === "failed"}>
          {lines.length > 0 ? (
            <>
              {note ? <p className="m-0 text-small text-ink-2">{note}</p> : null}
              <LogView lines={lines} maxHeight={360} />
              <LogActions lines={lines} />
            </>
          ) : (
            <p className="m-0 text-small text-ink-2">{unavailable}</p>
          )}
        </Fold>
      </div>

      <div className="flex flex-wrap items-start gap-2">
        <RunAgainButton
          key={run.id}
          runId={run.id}
          offerFreshCutoff={
            !run.spec.simulate &&
            !run.spec.postId &&
            cutoffSiteOf(run.spec) !== null &&
            !isDateCutoff(cutoffSiteOf(run.spec)) &&
            run.spec.advanced.sincePostId === undefined
          }
        />
        <OpenFolderButton key={`folder-${run.id}`} folder={folder} />
        {!active ? (
          <div className="ml-auto">
            <DeleteRunButton key={run.id} runId={run.id} />
          </div>
        ) : null}
      </div>
    </article>
  );
}

import Link from "next/link";
import { notFound } from "next/navigation";
import { DeleteRunButton, LogActions } from "@/components/history-detail-actions";
import { LiveRefresh } from "@/components/live-refresh";
import { RunAgainButton } from "@/components/run-again-button";
import { CommandBlock } from "@/components/ui/command-block";
import { LogView } from "@/components/ui/log-view";
import { Notice } from "@/components/ui/notice";
import { Stat } from "@/components/ui/stat";
import { Status } from "@/components/ui/status";
import { formatCommand } from "@/lib/command";
import { formatElapsed } from "@/lib/format";
import { maskSecrets } from "@/lib/mask";
import { endMessage, isActiveStatus } from "@/lib/run-copy";
import { settingsRows } from "@/lib/run-settings";
import { folderNameFor } from "@/lib/sites";
import { cutoffSiteOf, isDateCutoff } from "@/lib/twitter-id";
import { getRunLive } from "@/server/history";
import { getSettings, isValidRunId, readLogTail } from "@/server/store";

export const dynamic = "force-dynamic";

/** One DOM node per line: a 50k-line log would freeze the tab, so only the tail is rendered. */
const LOG_LINES_SHOWN = 2000;

export default async function HistoryDetailPage({ params }: PageProps<"/history/[id]">) {
  const { id } = await params;
  if (!isValidRunId(id)) notFound();

  const [run, settings, tail] = await Promise.all([getRunLive(id), getSettings(), readLogTail(id)]);
  if (!run) notFound();

  const outcome = endMessage(run, settings.galleryDlPath);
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
  const elapsed =
    run.startedAt && run.endedAt ? formatElapsed(Date.parse(run.endedAt) - Date.parse(run.startedAt)) : null;

  return (
    <main className="flex flex-col gap-8 pt-6 pb-16">
      <LiveRefresh active={isActiveStatus(run.status)} />
      <div className="flex flex-col gap-3">
        <Link href="/history" className="inline-flex min-h-10 items-center self-start text-small text-ink-2 underline underline-offset-2 hover:text-ink">
          Back to history
        </Link>
        <h1 className="m-0 font-mono text-display font-normal">{folderNameFor(run.spec)}</h1>
        <Status state={run.status}>{elapsed ? ` · ${elapsed}` : ""}</Status>
      </div>

      {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}

      <div className="grid max-w-md grid-cols-3 gap-4">
        <Stat value={run.counts.saved} label="saved" />
        <Stat value={run.counts.skipped} label="skipped" tone="muted" />
        <Stat
          value={run.counts.failed}
          label={run.counts.failed > 0 ? "✕ failed" : "failed"}
          tone={run.counts.failed > 0 ? "danger" : "default"}
        />
      </div>

      <section className="flex flex-col gap-3 border-t border-line pt-8">
        <h2 className="m-0 text-title">Settings used</h2>
        <dl className="m-0 grid max-w-xl grid-cols-[168px_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-label">
          {settingsRows(run).map(([term, value]) => (
            <div key={term} className="contents">
              <dt className="text-ink-2">{term}</dt>
              <dd className="m-0 font-mono text-code break-words">{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="flex flex-col gap-3 border-t border-line pt-8">
        <h2 className="m-0 text-title">Command</h2>
        <CommandBlock
          steps={run.steps.map((step) => ({
            label: step.label,
            command: maskSecrets(formatCommand(step.argv)),
          }))}
        />
      </section>

      <section className="flex flex-col gap-3 border-t border-line pt-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="m-0 text-title">Log</h2>
          {lines.length > 0 ? <LogActions lines={lines} /> : null}
        </div>
        {lines.length > 0 ? (
          <>
            {note ? <p className="m-0 text-small text-ink-2">{note}</p> : null}
            <LogView lines={lines} maxHeight={560} />
          </>
        ) : (
          <p className="m-0 text-small text-ink-2">{unavailable}</p>
        )}
      </section>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <RunAgainButton
          runId={run.id}
          offerFreshCutoff={
            !run.spec.simulate &&
            !run.spec.postId &&
            cutoffSiteOf(run.spec) !== null &&
            !isDateCutoff(cutoffSiteOf(run.spec)) &&
            run.spec.advanced.sincePostId === undefined
          }
        />
        {!isActiveStatus(run.status) ? <DeleteRunButton runId={run.id} /> : null}
      </div>
    </main>
  );
}

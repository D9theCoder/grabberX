"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { BackIcon, ChevronIcon, MoreIcon } from "@/components/icons";
import { LiveRefresh } from "@/components/live-refresh";
import { HEADER_BUTTON, PHONE_HEADER, TEXT_BUTTON } from "@/components/mobile/phone/account-screen";
import { PhoneConfirm } from "@/components/mobile/phone/confirm";
import { PhoneMenu } from "@/components/mobile/phone/menu";
import { runLine } from "@/components/mobile/phone/run-rows";
import { PhoneTabs, TAB_BAR_SPACE } from "@/components/mobile/phone/tab-bar";
import { phoneAct, usePhoneAccess } from "@/components/mobile/phone/use-phone-access";
import { RunProgressView } from "@/components/run-progress";
import { LogView } from "@/components/ui/log-view";
import { Notice } from "@/components/ui/notice";
import { Stat } from "@/components/ui/stat";
import { Status } from "@/components/ui/status";
import { formatElapsed } from "@/lib/format";
import { PHONE_PERMISSION_LABEL, phoneForbiddenMessage } from "@/lib/mobile-actions";
import type { PhoneAction } from "@/lib/mobile-actions";
import type { MobileRunSummary } from "@/lib/mobile-downloads";
import { isActiveStatus } from "@/lib/run-copy";
import { albumHref } from "@/lib/phone-routes";

const ACTION_BUTTON =
  "inline-flex min-h-12 flex-1 items-center justify-center rounded-lg px-4 text-body font-semibold transition-[scale,opacity] duration-120 ease-out active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100";

/** One run, as the desktop's run page shows it: outcome, counts, what it was set to, and the end of its log. */
export function RunScreen({
  run,
  outcome,
  settings,
  log,
  now,
}: {
  run: MobileRunSummary;
  outcome: { tone: "info" | "danger"; text: string } | null;
  settings: [string, string][];
  log: string[];
  now: number;
}) {
  const router = useRouter();
  const { access } = usePhoneAccess();
  const [menu, setMenu] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState<"stop" | "again" | "delete" | null>(null);
  const [message, setMessage] = useState<{ tone: "info" | "danger"; text: string } | null>(null);
  const [nowMs, setNowMs] = useState(now);
  useEffect(() => {
    setNowMs(Date.now());
  }, [now]);

  const active = isActiveStatus(run.status);
  // A phone that may start downloads stops the ones it started; any other run needs "Can manage runs".
  const canStop = active && run.status !== "stopping" && (access.canManageRuns || (access.canDownload && run.remote));
  const elapsed = run.startedAt && run.endedAt ? formatElapsed(Date.parse(run.endedAt) - Date.parse(run.startedAt)) : null;
  const finished = !active;

  async function act(kind: "stop" | "again" | "delete", action: PhoneAction) {
    setBusy(kind);
    setMessage(null);
    const result = await phoneAct(action);
    setBusy(null);
    if (!result.ok) {
      setMessage({ tone: "danger", text: result.error });
      return;
    }
    if (kind === "again" && result.runId) router.push(`/m/history/${encodeURIComponent(result.runId)}`);
    else if (kind === "delete") router.replace("/m/history");
    else router.refresh();
  }

  const stop = () => void act("stop", { action: "run.stop", runId: run.id });
  const again = () => void act("again", { action: "run.again", runId: run.id });

  return (
    <main className={TAB_BAR_SPACE}>
      <LiveRefresh active={active} />
      <div className={`${PHONE_HEADER} justify-between`}>
        <Link href="/m/history" className={TEXT_BUTTON}>
          <BackIcon className="size-6" />
          History
        </Link>
        <button type="button" aria-label="Run options" onClick={() => setMenu(true)} className={HEADER_BUTTON}>
          <MoreIcon className="size-6" strokeWidth={2.5} />
        </button>
      </div>

      <div className="flex flex-col gap-5 px-4 pb-6">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 text-display">
            <span className="min-w-0 truncate">{run.account}</span>
          </h1>
          <Status state={run.status}>{elapsed ? ` · ${elapsed}` : ""}</Status>
          <p className="m-0 text-small text-ink-2">{runLine(run, nowMs)}</p>
        </div>

        {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
        {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

        <div className="grid grid-cols-3 gap-3 rounded-lg bg-sunken px-3.5 py-3">
          <Stat value={run.counts.saved} label="saved" />
          <Stat value={run.counts.skipped} label="skipped" tone="muted" />
          <Stat value={run.counts.failed} label={run.counts.failed > 0 ? "✕ failed" : "failed"} tone={run.counts.failed > 0 ? "danger" : "default"} />
        </div>
        <RunProgressView progress={run.progress} active={active} completed={run.status === "done"} />

        <div className="flex gap-2">
          {active ? (
            <button type="button" className={`${ACTION_BUTTON} bg-fill text-danger`} disabled={!canStop || busy !== null} onClick={stop}>
              {busy === "stop" ? "Stopping…" : run.status === "queued" ? "Cancel" : "Stop"}
            </button>
          ) : (
            <button type="button" className={`${ACTION_BUTTON} bg-primary text-on-primary`} disabled={!access.canDownload || busy !== null} onClick={again}>
              {busy === "again" ? "Queuing…" : "Run again"}
            </button>
          )}
          {run.status === "done" && !run.simulate ? (
            <Link href={albumHref(run.account)} className={`${ACTION_BUTTON} bg-fill text-accent`}>
              Open album
            </Link>
          ) : null}
        </div>
        {/* Two lines are kept: the PC says what this phone may do after the page is drawn. */}
        <p className="-mt-3 mb-0 min-h-9 text-small text-ink-2">
          {active && !canStop && run.status !== "stopping"
            ? phoneForbiddenMessage("canManageRuns")
            : finished && !access.canDownload
              ? phoneForbiddenMessage("canDownload")
              : null}
        </p>

        <details className="group rounded-lg bg-sunken">
          <summary className="flex min-h-11.5 cursor-pointer list-none items-center justify-between px-3.5 text-body [&::-webkit-details-marker]:hidden">
            Settings used
            <ChevronIcon aria-hidden="true" strokeWidth={2} className="size-3.5 text-ink-2 transition-transform duration-220 ease-slide group-open:rotate-90" />
          </summary>
          <dl className="m-0 border-t border-line [&>*+*]:border-t [&>*+*]:border-line">
            {settings.map(([term, value]) => (
              <div key={term} className="mx-3.5 flex flex-col py-2">
                <dt className="text-small text-ink-2">{term}</dt>
                <dd className="m-0 text-label break-words">{value}</dd>
              </div>
            ))}
          </dl>
        </details>

        <section className="flex flex-col gap-1.5" aria-labelledby="run-log-heading">
          <h2 id="run-log-heading" className="m-0 px-3.5 text-label font-semibold">
            Log
          </h2>
          {log.length > 0 ? (
            <>
              <LogView lines={log} maxHeight={360} />
              <p className="m-0 text-small text-ink-2">The last {log.length} lines. The full log is on the PC.</p>
            </>
          ) : (
            <p className="m-0 text-small text-ink-2">This run has no log yet.</p>
          )}
        </section>
      </div>
      <PhoneTabs current="history" />

      {menu ? (
        <PhoneMenu
          label="Run options"
          onClose={() => setMenu(false)}
          groups={[
            {
              title: "This run",
              items: [
                ...(active
                  ? [{ label: run.status === "queued" ? "Cancel" : "Stop", danger: true, disabled: !canStop, hint: canStop ? undefined : `Needs "${PHONE_PERMISSION_LABEL.canManageRuns}".`, press: stop }]
                  : [{ label: "Run again", disabled: !access.canDownload, hint: access.canDownload ? undefined : `Needs "${PHONE_PERMISSION_LABEL.canDownload}".`, press: again }]),
                ...(run.status === "done" && !run.simulate
                  ? [{ label: "Open album", press: () => router.push(albumHref(run.account)) }]
                  : []),
                {
                  label: "Delete from History",
                  danger: true,
                  disabled: active || !access.canManageRuns,
                  hint: active ? "Stop it first." : access.canManageRuns ? undefined : `Needs "${PHONE_PERMISSION_LABEL.canManageRuns}".`,
                  press: () => setConfirmDelete(true),
                },
              ],
            },
          ]}
        />
      ) : null}
      {confirmDelete ? (
        <PhoneConfirm
          title="Delete this run?"
          body="Its record and log leave History on the PC. Downloaded files stay in the library."
          action="Delete"
          onClose={() => setConfirmDelete(false)}
          onConfirm={() => void act("delete", { action: "run.delete", runId: run.id })}
        />
      ) : null}
    </main>
  );
}

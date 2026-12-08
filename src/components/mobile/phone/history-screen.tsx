"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { MoreIcon } from "@/components/icons";
import { LiveRefresh } from "@/components/live-refresh";
import { HEADER_BUTTON, PHONE_HEADER } from "@/components/mobile/phone/account-screen";
import { PhoneConfirm } from "@/components/mobile/phone/confirm";
import { PhoneMenu } from "@/components/mobile/phone/menu";
import { PhoneRunList } from "@/components/mobile/phone/run-rows";
import { PhoneTabs, TAB_BAR_SPACE } from "@/components/mobile/phone/tab-bar";
import { phoneAct, usePhoneAccess } from "@/components/mobile/phone/use-phone-access";
import { useStored } from "@/components/mobile/phone/use-stored";
import { Notice } from "@/components/ui/notice";
import { formatCount } from "@/lib/format";
import { dayGroupOf } from "@/lib/history-groups";
import { PHONE_PERMISSION_LABEL } from "@/lib/mobile-actions";
import type { PhoneAction } from "@/lib/mobile-actions";
import type { MobileRunSummary } from "@/lib/mobile-downloads";
import { isActiveStatus } from "@/lib/run-copy";

type HistoryFilter = "all" | "active" | "failed" | "finished";

const FILTERS: { value: HistoryFilter; label: string }[] = [
  { value: "all", label: "All runs" },
  { value: "active", label: "Running and queued" },
  { value: "failed", label: "Failed" },
  { value: "finished", label: "Finished" },
];

const MATCHES: Record<HistoryFilter, (run: MobileRunSummary) => boolean> = {
  all: () => true,
  active: (run) => isActiveStatus(run.status),
  failed: (run) => run.status === "failed",
  finished: (run) => !isActiveStatus(run.status),
};

/** Runs arrive newest first, so a heading starts wherever the day changes. */
function byDay(runs: MobileRunSummary[], now: number): { title: string; runs: MobileRunSummary[] }[] {
  const groups: { title: string; runs: MobileRunSummary[] }[] = [];
  for (const run of runs) {
    const at = run.endedAt ?? run.startedAt;
    const title = dayGroupOf(new Date(at ?? now), new Date(now));
    const last = groups.at(-1);
    if (last?.title === title) last.runs.push(run);
    else groups.push({ title, runs: [run] });
  }
  return groups;
}

/** Every run on the PC, newest first, as on the desktop History page, with its actions in the ⋯ menu. */
export function HistoryScreen({ runs, now, total }: { runs: MobileRunSummary[]; now: number; total: number }) {
  const router = useRouter();
  const { access } = usePhoneAccess();
  const [filter, setFilter] = useStored<HistoryFilter>("gather-m-history-filter", "all", FILTERS.map((entry) => entry.value));
  const [menu, setMenu] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "danger"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [nowMs, setNowMs] = useState(now);

  // The server's clock renders the first frame, so hydration matches; after that the phone's clock takes over.
  useEffect(() => {
    setNowMs(Date.now());
  }, [now]);

  const visible = runs.filter(MATCHES[filter]);
  const active = runs.filter((run) => isActiveStatus(run.status));
  const queued = active.filter((run) => run.status === "queued");
  const failed = runs.filter((run) => run.status === "failed");
  const finished = runs.length - active.length;

  async function act(action: PhoneAction, done: (result: { started?: number; skipped?: number; count?: number }) => string) {
    setBusy(true);
    setMessage(null);
    const result = await phoneAct(action);
    setBusy(false);
    if (!result.ok) {
      setMessage({ tone: "danger", text: result.error });
      return;
    }
    setMessage({ tone: "info", text: done(result) });
    router.refresh();
  }

  const lacking = (permission: "canDownload" | "canManageRuns") =>
    access[permission] ? undefined : `Needs "${PHONE_PERMISSION_LABEL[permission]}".`;

  const summary =
    filter === "all"
      ? `${formatCount(runs.length)} ${runs.length === 1 ? "run" : "runs"}${active.length > 0 ? `, ${formatCount(active.length)} active` : ""}`
      : `${FILTERS.find((entry) => entry.value === filter)!.label} · ${formatCount(visible.length)}`;

  return (
    <main className={TAB_BAR_SPACE}>
      <LiveRefresh active={active.length > 0} />
      <div className={`${PHONE_HEADER} justify-end`}>
        <button type="button" aria-label="History options" onClick={() => setMenu(true)} className={HEADER_BUTTON}>
          <MoreIcon className="size-6" strokeWidth={2.5} />
        </button>
      </div>
      <div className="px-4 pb-5">
        <h1 className="m-0 text-display">History</h1>
        <p className="mt-0.5 mb-3 text-small text-ink-2 tabular-nums">{summary}</p>
        {total > runs.length ? (
          <p className="mt-0 mb-3 text-small text-ink-2">The newest {formatCount(runs.length)} of {formatCount(total)} runs. The rest are on the PC.</p>
        ) : null}
        {message ? (
          <div className="mb-3">
            <Notice tone={message.tone}>{message.text}</Notice>
          </div>
        ) : null}
        {visible.length === 0 ? (
          <p className="m-0 py-6 text-body text-ink-2">
            {runs.length === 0 ? "No runs yet. Start one from Download." : "No runs match. Choose All runs in the menu."}
          </p>
        ) : (
          <div className="flex flex-col gap-5">
            {byDay(visible, nowMs).map((group) => (
              <section key={group.title} aria-label={group.title}>
                <h2 className="m-0 px-3.5 pb-1.5 text-label font-semibold">{group.title}</h2>
                <PhoneRunList runs={group.runs} now={nowMs} empty="" />
              </section>
            ))}
          </div>
        )}
      </div>
      <PhoneTabs current="history" />

      {menu ? (
        <PhoneMenu
          label="History options"
          onClose={() => setMenu(false)}
          groups={[
            { title: "Show", items: FILTERS.map(({ value, label }) => ({ label, on: filter === value, press: () => setFilter(value) })) },
            {
              title: "Runs",
              items: [
                {
                  label: failed.length > 0 ? `Retry failed (${formatCount(failed.length)})` : "Retry failed",
                  disabled: busy || failed.length === 0 || !access.canDownload,
                  hint: lacking("canDownload"),
                  press: () =>
                    void act({ action: "runs.retryFailed", runIds: failed.map((run) => run.id) }, ({ started = 0, skipped = 0 }) =>
                      started === 0
                        ? "Every failed account is already queued or running."
                        : `Queued ${formatCount(started)} ${started === 1 ? "account" : "accounts"} again${skipped > 0 ? `, ${formatCount(skipped)} already active` : ""}.`,
                    ),
                },
                {
                  label: "Stop all runs",
                  danger: true,
                  disabled: busy || active.length === 0 || !access.canManageRuns,
                  hint: lacking("canManageRuns"),
                  press: () => void act({ action: "runs.stopAll" }, ({ count = 0 }) => `Stopped ${formatCount(count)} ${count === 1 ? "run" : "runs"}.`),
                },
                {
                  label: "Clear the queue",
                  disabled: busy || queued.length === 0 || !access.canManageRuns,
                  hint: lacking("canManageRuns"),
                  press: () =>
                    void act({ action: "runs.clearQueue" }, ({ count = 0 }) => `Took ${formatCount(count)} ${count === 1 ? "run" : "runs"} out of the queue.`),
                },
                {
                  label: "Clear finished runs",
                  danger: true,
                  disabled: busy || finished === 0 || !access.canManageRuns,
                  hint: lacking("canManageRuns"),
                  press: () => setConfirmClear(true),
                },
              ],
            },
          ]}
        />
      ) : null}
      {confirmClear ? (
        <PhoneConfirm
          title="Clear finished runs?"
          body="Their records and logs leave History on the PC. Downloaded files stay in the library."
          action="Clear"
          onClose={() => setConfirmClear(false)}
          onConfirm={() =>
            void act({ action: "runs.clearHistory" }, ({ count = 0 }) => `Cleared ${formatCount(count)} ${count === 1 ? "run" : "runs"} from History.`)
          }
        />
      ) : null}
    </main>
  );
}

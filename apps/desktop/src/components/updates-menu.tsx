"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import type { ReactNode } from "react";
import { clearQueuedRuns, pausedAccountList, setAccountPausedAction, stopAllRuns, stopRun } from "@/app/actions";
import { updateAccount, updateAll, updateStale } from "@/app/library/actions";
import { DeleteFolderDialog } from "@/components/library/delete-folder";
import { SetAccountDialog } from "@/components/library/set-account-dialog";
import { FirstFilePrompt } from "@/components/first-file-prompt";
import { PausedMark } from "@/components/paused-mark";
import { ChevronIcon, ReloadIcon } from "@/components/icons";
import { useShadcn } from "@/components/look-provider";
import { SidebarMenuButton } from "@/components/shadcn/sidebar";
import { useTasks } from "@/components/use-tasks";
import { Button, Spinner } from "@/components/ui/button";
import { FloatingPanel } from "@/components/ui/glass";
import { useNow } from "@/components/use-now";
import { usePresence } from "@/components/use-presence";
import { useUpdateCheck } from "@/components/use-update-check";
import { cn } from "@/lib/cn";
import { notifyPausedChanged, PAUSED_CHANGED_EVENT } from "@/lib/paused-events";
import { notifyRunsChanged, taskDetail } from "@/lib/task-list";
import type { TaskSummary } from "@/lib/task-list";
import { checkSummary, newFilesLabel, unknownGroups, updatesOverview } from "@/lib/update-check";
import type { UnknownGroup } from "@/lib/update-check";
import { updateAccountMessage, updateAllMessage } from "@/lib/update-messages";
import { formatCount } from "@grabberx/shared/lib/format";

/** The paused accounts, read again when one is paused or resumed anywhere in the app. */
function usePausedAccounts(open: boolean): [string[], (folders: string[]) => void] {
  const [paused, setPaused] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    const load = () =>
      pausedAccountList()
        .then((list) => live && setPaused(list))
        .catch(() => undefined);
    void load();
    window.addEventListener(PAUSED_CHANGED_EVENT, load);
    return () => {
      live = false;
      window.removeEventListener(PAUSED_CHANGED_EVENT, load);
    };
    // Read again each time the menu opens: a run can pause an account by itself.
  }, [open]);
  return [paused, setPaused];
}

function ProgressBar({ task }: { task: TaskSummary }) {
  const label = `${task.folder} progress`;
  if (task.status === "queued") {
    return <div aria-hidden="true" className="h-1 w-full rounded-full bg-line" />;
  }
  if (task.percent === undefined) {
    // No total from the site: a moving stripe says it works without claiming how far.
    return (
      <div role="progressbar" aria-label={label} className="h-1 w-full overflow-hidden rounded-full bg-line">
        <div className="h-full w-1/3 animate-[gx-stripe_1.4s_ease-in-out_infinite] rounded-full bg-primary motion-reduce:animate-none" />
      </div>
    );
  }
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={task.percent} className="h-1 w-full overflow-hidden rounded-full bg-line">
      <div className="h-full w-full rounded-full bg-primary transition-transform duration-progress ease-linear" style={{ transform: `translateX(${task.percent - 100}%)` }} />
    </div>
  );
}

function Section({ title, count, action, children }: { title: string; count?: number; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col border-t border-line pt-1.5 first:border-t-0 first:pt-0">
      <div className="flex min-h-7 items-center justify-between gap-2 px-2">
        <h3 className="m-0 text-small font-semibold text-ink-2">
          {title}
          {count !== undefined ? <span className="ml-1.5 font-normal tabular-nums">{formatCount(count)}</span> : null}
        </h3>
        {action}
      </div>
      <ul className="m-0 flex list-none flex-col p-0">{children}</ul>
    </section>
  );
}

const DIALOG = "[role='dialog'], [role='alertdialog']";
const ROW = "flex items-center gap-2 rounded-sm px-2 py-1.5";
/** Stop and its like: nothing is lost by them, so they are plain words. */
const PLAIN_BUTTON = "rounded-sm px-2 py-1 text-small font-medium text-ink transition-colors duration-press hover:bg-fill disabled:text-ink-3";
const ROW_BUTTON =
  "flex-none rounded-sm px-2 py-1 text-small font-medium text-link transition-colors duration-press hover:bg-fill disabled:text-ink-3";

/** The accounts one thing kept from being checked, with what can be done about it. */
function UnknownSection({
  group,
  disabled,
  onRecheck,
  onUpdate,
  onDelete,
  onSetAccount,
  onLeave,
}: {
  group: UnknownGroup;
  disabled: boolean;
  onRecheck: () => void;
  onUpdate: (folder: string) => void;
  onDelete: (folder: string) => void;
  onSetAccount: (folder: string) => void;
  /** Another page is opened. */
  onLeave: () => void;
}) {
  const { kind, title, results } = group;
  return (
    <section aria-label={title}>
      <div className="flex items-center justify-between gap-2">
        <h4 className="m-0 text-small font-semibold">
          {title} <span className="font-normal tabular-nums">{formatCount(results.length)}</span>
        </h4>
        <button type="button" disabled={disabled} onClick={onRecheck} className={cn(ROW_BUTTON, "-mr-2")}>
          {results.length === 1 ? "Check again" : "Check these again"}
        </button>
      </div>
      <ul className="m-0 flex list-none flex-col p-0">
        {results.map((result) => (
          <li key={result.folder} title={result.reason} className="flex min-h-7 items-center gap-2">
            <Link href={`/library/${encodeURIComponent(result.folder)}`} onClick={onLeave} className="min-w-0 flex-1 truncate font-medium text-ink hover:underline">
              {result.folder}
            </Link>
            {kind === "other" ? <span className="min-w-0 flex-[2] truncate">{result.reason}</span> : null}
            {(kind === "auth" || kind === "notFound") && result.page ? (
              <a href={result.page} target="_blank" rel="noreferrer" aria-label={`Open the page of ${result.folder}`} className={cn(ROW_BUTTON, "-mr-2")}>
                Open the page
              </a>
            ) : null}
            {kind === "noSite" ? (
              <button type="button" aria-label={`Set account of ${result.folder}`} onClick={() => onSetAccount(result.folder)} className={cn(ROW_BUTTON, "-mr-2")}>
                Set account…
              </button>
            ) : null}
            {kind === "browserCheck" ? (
              <button type="button" disabled={disabled} aria-label={`Update ${result.folder}`} onClick={() => onUpdate(result.folder)} className={cn(ROW_BUTTON, "-mr-2")}>
                Update
              </button>
            ) : null}
            {kind === "gone" ? (
              <button type="button" disabled={disabled} aria-label={`Delete ${result.folder}`} onClick={() => onDelete(result.folder)} className={cn(ROW_BUTTON, "-mr-2 text-danger")}>
                Delete…
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One run that is going or waiting, with its progress and Stop. */
export function TaskRow({ task, disabled, onStop, onNavigate }: { task: TaskSummary; disabled: boolean; onStop: () => void; onNavigate: () => void }) {
  const kind = task.simulate ? " · preview" : task.scheduled ? " · automatic" : "";
  return (
    <li className={cn(ROW, "flex-col items-stretch gap-1")}>
      <div className="flex items-center gap-2">
        <Link href={`/history/${encodeURIComponent(task.id)}`} onClick={onNavigate} className="min-w-0 flex-1 truncate font-medium hover:underline">
          {task.folder}
          {kind ? <span className="font-normal text-ink-2">{kind}</span> : null}
        </Link>
        {task.status !== "stopping" ? (
          <button type="button" disabled={disabled} aria-label={`${task.status === "queued" ? "Cancel" : "Stop"} ${task.folder}`} onClick={onStop} className={cn(PLAIN_BUTTON, "flex-none")}>
            {task.status === "queued" ? "Cancel" : "Stop"}
          </button>
        ) : null}
      </div>
      {task.status === "queued" ? null : <ProgressBar task={task} />}
      <span className="truncate text-small tabular-nums">{task.status === "stopping" ? "Stopping" : taskDetail(task)}</span>
    </li>
  );
}

/**
 * The one place for what runs and what could be updated, behind a row of the sidebar: Check for updates, every run with
 * its progress, those that wait, what the last check found, and the paused accounts.
 */
export function UpdatesMenu({ className }: { className?: string }) {
  // Open on the page it was opened on: going to another page closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const pathname = usePathname();
  const open = openOn === pathname;
  const setOpen = (next: boolean | ((open: boolean) => boolean)) =>
    setOpenOn((current) => ((typeof next === "function" ? next(current === pathname) : next) ? pathname : null));
  const tasks = useTasks();
  const check = useUpdateCheck(`${tasks.length} ${open}`);
  const [paused, setPaused] = usePausedAccounts(open);
  const [busy, setBusy] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [settingAccount, setSettingAccount] = useState<string | null>(null);
  const now = useNow(open, 30_000);
  const [message, setMessage] = useState<{ tone: "info" | "danger"; text: string } | null>(null);
  const [, startTransition] = useTransition();
  const router = useRouter();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const { shown: showPanel } = usePresence(open, panelRef);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      // A dialog of the panel is drawn over the page, not in it, and so are the dialog's own menus.
      if (!root.current?.contains(event.target as Node) && !document.querySelector(DIALOG)) setOpenOn(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector(DIALOG)) return;
      setOpenOn(null);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const checking = check.state.status === "checking";
  const goingOn = tasks.filter((task) => task.status !== "queued");
  const inLine = tasks.filter((task) => task.status === "queued");
  const { waiting, pausedWithNew, unknown } = updatesOverview(
    check.state,
    tasks.filter((task) => !task.simulate).map((task) => task.folder),
    paused,
  );
  const running = goingOn.length > 0;
  const count = waiting.length + tasks.length;

  function act(key: string, run: () => Promise<{ tone: "info" | "danger"; text: string } | null>) {
    setBusy(key);
    setMessage(null);
    startTransition(async () => {
      try {
        setMessage(await run());
      } catch {
        setMessage({ tone: "danger", text: "That didn't work. Try again." });
      } finally {
        setBusy(null);
      }
    });
  }

  const updateOne = (folder: string) =>
    act(folder, async () => {
      const result = await updateAccount(folder);
      if (!result.ok) return { tone: "danger", text: result.error };
      notifyRunsChanged();
      await check.reload();
      return updateAccountMessage(folder, result.data);
    });

  const updateMany = (key: string, run: typeof updateAll) =>
    act(key, async () => {
      const result = await run();
      if (!result.ok) return { tone: "danger", text: result.error };
      if (result.data.started > 0) notifyRunsChanged();
      await check.reload();
      return updateAllMessage(result.data);
    });

  const resume = (folder: string) =>
    act(`resume:${folder}`, async () => {
      const result = await setAccountPausedAction({ folder, paused: false });
      if (!result.ok) return { tone: "danger", text: result.error };
      setPaused(result.data);
      notifyPausedChanged();
      return { tone: "info", text: `Automatic updates include ${folder} again.` };
    });

  const stop = (task: TaskSummary) =>
    act(`stop:${task.id}`, async () => {
      await stopRun(task.id);
      notifyRunsChanged();
      return null;
    });

  const batch = (key: string, run: () => Promise<unknown>) =>
    act(key, async () => {
      await run();
      notifyRunsChanged();
      return null;
    });

  const startCheck = () =>
    act("check", async () => {
      await check.start();
      return null;
    });

  const recheck = (key: string, results: readonly { folder: string }[]) =>
    act(key, async () => {
      await check.recheck(results.map((result) => result.folder));
      return null;
    });

  const openAccount = (folder: string) => {
    setOpen(false);
    router.push(`/library/${encodeURIComponent(folder)}`);
  };

  const summary = check.state.status === "idle" ? "Look for new posts without downloading them." : checkSummary(check.state, now || undefined);
  const label = checking ? "Checking for updates" : count > 0 ? `Updates: ${formatCount(count)}` : "Updates";

  const shadcn = useShadcn();
  const mark = checking || running ? <Spinner /> : <ReloadIcon strokeWidth={shadcn ? undefined : 2.25} className={shadcn ? undefined : "size-3.75"} />;
  const trigger = {
    ref: button,
    "aria-expanded": open,
    "aria-controls": panelId,
    "aria-label": label,
    title: label,
    onClick: () => setOpen((value) => !value),
  };
  const words = (
    <>
      <span className="max-md:sr-only">Updates</span>
      {/* Its place is kept, so a count that comes and goes moves nothing beside it. */}
      <span className="ml-auto text-right md:min-w-4 text-small font-semibold text-link tabular-nums">{count > 99 ? "99+" : count > 0 ? count : ""}</span>
      {/* What tells it from the pages above it. */}
      <ChevronIcon className="size-3! flex-none text-ink-3 max-md:hidden" />
    </>
  );

  return (
    // In a narrow window the panel hangs from the whole bar instead, which it would run out of from here.
    <div ref={root} className={cn("flex md:relative", className)}>
      <FirstFilePrompt tasks={tasks} />
      <DeleteFolderDialog folder={deleting} size={null} onClose={() => setDeleting(null)} onDeleted={() => router.refresh()} />
      <SetAccountDialog
        folder={settingAccount}
        onClose={() => setSettingAccount(null)}
        onMessage={(said) => {
          setMessage(said);
          void check.reload();
        }}
      />
      {shadcn ? (
        <SidebarMenuButton {...trigger} type="button" data-updates-row className={cn(open && "bg-sidebar-accent/60")}>
          <span className="flex size-4 flex-none items-center justify-center">{mark}</span>
          {words}
        </SidebarMenuButton>
      ) : (
        <button
          {...trigger}
          type="button"
          data-updates-row
          className={cn("flex h-8 flex-1 items-center gap-2.25 rounded-sm px-2.25 text-[13.5px] max-md:px-2", open ? "bg-fill" : "hover:bg-fill")}
        >
          <span className="flex size-4.25 flex-none items-center justify-center text-ink-2">{mark}</span>
          {words}
        </button>
      )}
      {showPanel ? (
        <FloatingPanel
          ref={panelRef}
          id={panelId}
          role="region"
          aria-label="Updates"
          data-glass="menu"
          className="motion-menu-in absolute top-[calc(100%+8px)] right-2 z-50 flex max-h-[min(36rem,80dvh)] w-[min(25rem,calc(100vw-16px))] origin-top-right flex-col md:-top-1 md:right-auto md:max-h-[min(36rem,calc(100dvh-17rem))] md:left-[calc(100%+18px)] md:origin-top-left"
          plain="rounded-[10px] bg-surface p-1.25 text-ink shadow-float"
        >
          <div className="flex flex-col gap-2 px-2 pt-1.5 pb-2">
            <div className="flex items-center justify-between gap-3">
              <h2 className="m-0 text-label font-semibold">Updates</h2>
              {checking ? (
                <Button size="sm" variant="plain" onClick={() => void check.cancel().catch(() => undefined)}>
                  Stop checking
                </Button>
              ) : (
                <Button size="sm" variant="primary" loading={busy === "check"} disabled={busy !== null} onClick={startCheck}>
                  Check for updates
                </Button>
              )}
            </div>
            <p role="status" className="m-0 text-small tabular-nums">
              {summary}
            </p>
            {checking && check.state.status === "checking" && check.state.total > 0 ? (
              <div
                role="progressbar"
                aria-label="Accounts checked"
                aria-valuemin={0}
                aria-valuemax={check.state.total}
                aria-valuenow={check.state.checked}
                className="h-1 w-full overflow-hidden rounded-full bg-line"
              >
                <div
                  className="h-full w-full rounded-full bg-primary transition-transform duration-progress ease-linear"
                  style={{ transform: `translateX(${(check.state.checked / check.state.total) * 100 - 100}%)` }}
                />
              </div>
            ) : null}
            {message ? <p className={cn("m-0 text-small", message.tone === "danger" ? "text-danger" : "text-ink-2")}>{message.text}</p> : null}
          </div>

          <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto [scrollbar-gutter:stable]">
            {goingOn.length > 0 ? (
              <Section
                title="Running"
                count={goingOn.length}
                action={
                  tasks.length > 1 ? (
                    <button type="button" disabled={busy !== null} onClick={() => batch("stop-all", stopAllRuns)} className={PLAIN_BUTTON}>
                      Stop all
                    </button>
                  ) : undefined
                }
              >
                {goingOn.map((task) => (
                  <TaskRow key={task.id} task={task} disabled={busy !== null} onStop={() => stop(task)} onNavigate={() => setOpen(false)} />
                ))}
              </Section>
            ) : null}

            {inLine.length > 0 ? (
              <Section
                title="Waiting"
                count={inLine.length}
                action={
                  <button type="button" disabled={busy !== null} onClick={() => batch("clear", clearQueuedRuns)} className={PLAIN_BUTTON}>
                    Clear queue
                  </button>
                }
              >
                {inLine.map((task) => (
                  <TaskRow key={task.id} task={task} disabled={busy !== null} onStop={() => stop(task)} onNavigate={() => setOpen(false)} />
                ))}
              </Section>
            ) : null}

            {waiting.length > 0 ? (
              <Section
                title="New posts found"
                count={waiting.length}
                action={
                  waiting.length > 1 ? (
                    <button type="button" disabled={busy !== null} onClick={() => updateMany("stale", updateStale)} className={ROW_BUTTON}>
                      {busy === "stale" ? "Queuing…" : `Update all ${formatCount(waiting.length)}`}
                    </button>
                  ) : undefined
                }
              >
                {waiting.map((result) => (
                  <li key={result.folder} className={ROW}>
                    <button type="button" onClick={() => openAccount(result.folder)} className="min-w-0 flex-1 truncate text-left hover:underline">
                      {result.folder}
                    </button>
                    <span className="flex-none text-small text-ink-2 tabular-nums">{newFilesLabel(result)}</span>
                    <button type="button" disabled={busy !== null} onClick={() => updateOne(result.folder)} className={ROW_BUTTON}>
                      {busy === result.folder ? "Queuing…" : "Update"}
                    </button>
                  </li>
                ))}
              </Section>
            ) : null}

            {paused.length > 0 ? (
              <Section title="Paused" count={paused.length}>
                {paused.map((folder) => {
                  const found = pausedWithNew.find((result) => result.folder.toLowerCase() === folder.toLowerCase());
                  return (
                    <li key={folder} className={ROW}>
                      <button type="button" onClick={() => openAccount(folder)} className="min-w-0 flex-1 truncate text-left hover:underline">
                        {folder}
                      </button>
                      {found ? <span className="flex-none text-small text-ink-2 tabular-nums">{newFilesLabel(found)}</span> : null}
                      <PausedMark />
                      <button type="button" disabled={busy !== null} onClick={() => resume(folder)} className={ROW_BUTTON}>
                        Resume
                      </button>
                    </li>
                  );
                })}
              </Section>
            ) : null}

            {unknown.length > 0 ? (
              <details className="border-t border-line px-2 pt-1.5 text-small text-ink-2">
                <summary className="cursor-pointer py-1">Not checked ({formatCount(unknown.length)})</summary>
                <div className="flex flex-col gap-2 pb-1.5">
                  {unknown.length > 1 ? (
                    <button type="button" disabled={busy !== null || checking} onClick={() => recheck("again", unknown)} className={cn(ROW_BUTTON, "-ml-2 self-start")}>
                      Check all {formatCount(unknown.length)} again
                    </button>
                  ) : null}
                  {unknownGroups(unknown).map((group) => (
                    <UnknownSection
                      key={group.kind}
                      group={group}
                      disabled={busy !== null || checking}
                      onRecheck={() => recheck(`again:${group.kind}`, group.results)}
                      onUpdate={updateOne}
                      onDelete={setDeleting}
                      onSetAccount={setSettingAccount}
                      onLeave={() => setOpen(false)}
                    />
                  ))}
                </div>
              </details>
            ) : null}

            {tasks.length === 0 && waiting.length === 0 && paused.length === 0 && unknown.length === 0 ? (
              <p className="m-0 px-2 py-2 text-small text-ink-2">
                {check.state.status === "done" ? "Nothing is waiting for an update." : "Nothing is updating."}
              </p>
            ) : null}
          </div>

          <div className="mt-1 flex items-center justify-between gap-2 border-t border-line px-1 pt-1">
            <Link
              href="/history"
              onClick={() => setOpen(false)}
              className="rounded-sm px-1.5 py-1.5 text-small text-ink-2 transition-colors duration-press hover:bg-fill hover:text-ink"
            >
              Open History
            </Link>
            <button
              type="button"
              disabled={busy !== null}
              title="Updates every account that isn't paused, without checking first"
              onClick={() => updateMany("*", updateAll)}
              className="rounded-sm px-2 py-1.5 text-small text-ink-2 transition-colors duration-press hover:bg-fill hover:text-ink disabled:text-ink-3"
            >
              {busy === "*" ? "Queuing…" : "Update every account"}
            </button>
          </div>
        </FloatingPanel>
      ) : null}
    </div>
  );
}

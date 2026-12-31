/** What History, the run screen and the Download screen say about runs, and what they let the phone do. */
import { formatBytes, formatCount, formatElapsed, formatRelative } from "@grabberx/shared/lib/format";
import { dayGroupOf } from "@grabberx/shared/lib/history-groups";
import { PHONE_PERMISSION_LABEL } from "@grabberx/shared/lib/mobile-actions";
import type { PhoneAccess, PhonePermission } from "@grabberx/shared/lib/mobile-actions";
import type { MobileRunSummary } from "@grabberx/shared/lib/mobile-downloads";
import { formatEta, formatSpeed, progressFraction } from "@grabberx/shared/lib/progress";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import type { RunStatus } from "@grabberx/shared/lib/spec";
import { contentText } from "@grabberx/shared/lib/stories";
import { counted } from "./look";
import { isPhoneRun } from "./phone-runs";

export const ACTIVE_POLL_MS = 2000;
export const IDLE_POLL_MS = 6000;
const RECENT_FINISHED = 3;

export const STATUS_WORD: Record<RunStatus, string> = {
  queued: "Queued",
  running: "Running",
  stopping: "Stopping",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
  interrupted: "Interrupted",
};

const MEDIA_WORDS = { images: "Images", videos: "Videos", all: "Images and videos" } as const;

/** What a run downloads and when, in one quiet line. */
export function runLine(run: MobileRunSummary, now: number): string {
  const parts: string[] = [run.postId ? `Post ${run.postId}` : MEDIA_WORDS[run.media]];
  if (run.content) parts.push(contentText(run));
  if (isPhoneRun(run.id)) parts.push("On this phone");
  if (run.simulate) parts.push("Preview");
  if (run.scheduled) parts.push("Scheduled");
  if (run.status === "queued") parts.push(run.hold ? run.hold : run.position > 0 ? `#${run.position} in line` : "Waiting");
  else if (isActiveStatus(run.status) && run.hold) parts.push(run.hold);
  else if (isActiveStatus(run.status) && run.steps > 1 && run.step) parts.push(`${run.step} ${run.stepIndex + 1} of ${run.steps}`);
  else {
    const at = run.endedAt ?? run.startedAt;
    if (at) parts.push(formatRelative(at, new Date(now)));
  }
  return parts.join(" · ");
}

export function elapsedOf(run: MobileRunSummary): string | null {
  return run.startedAt && run.endedAt ? formatElapsed(Date.parse(run.endedAt) - Date.parse(run.startedAt)) : null;
}

export interface ProgressLines {
  /** Null when the site gave no total, so there is no bar. */
  fraction: number | null;
  estimate: string | null;
  details: string | null;
}

export function progressLines(run: MobileRunSummary): ProgressLines | null {
  const { progress } = run;
  if (!progress) return null;
  const active = isActiveStatus(run.status);
  const processed = progress.processed ?? 0;
  const completed = run.status === "done" && progress.total !== undefined && processed > 0;
  const fraction = progress.total ? (completed ? 1 : progressFraction(progress, !active)) : null;
  const percent = fraction === null ? null : Math.floor(fraction * 100);
  const estimate =
    percent === null
      ? null
      : completed
        ? `100% · ${counted(processed, "post")}`
        : `About ${percent}% · ${formatCount(processed)} of ~${formatCount(progress.total!)} posts`;
  const details: string[] = [];
  if (active) details.push(formatSpeed(progress.bytesPerSec));
  else if (progress.bytes > 0) details.push(`avg ${formatSpeed(progress.bytesPerSec)}`);
  if (progress.bytes > 0) details.push(`${formatBytes(progress.bytes)} downloaded`);
  if (active && progress.etaSeconds !== undefined) details.push(`${formatEta(progress.etaSeconds)} left`);
  if (details.length === 0 && fraction === null) return null;
  return { fraction, estimate, details: details.join(" · ") || null };
}

/** Said of a run the PC was on when it was last asked. */
export const LAST_SEEN = "When your PC last answered";
/**
 * The PC's runs as they can be shown now. What it was on when it went away may be over by now, so nothing of that goes on
 * here: no account is busy with it, and no progress moves.
 */
export const runsAsLastSeen = (runs: readonly MobileRunSummary[], away: boolean): readonly MobileRunSummary[] =>
  away ? runs.map((run) => (isActiveStatus(run.status) ? { ...run, progress: undefined, hold: LAST_SEEN } : run)) : runs;
/** The PC's runs that go on right now, as far as anyone can tell: none while it can't be reached. */
export const runsGoingOn = <T extends Pick<MobileRunSummary, "status">>(runs: readonly T[] | undefined, away: boolean): readonly T[] =>
  away ? [] : (runs ?? []).filter((run) => isActiveStatus(run.status));

/** Active runs first, then the last few that ended. */
export function recentRuns(runs: readonly MobileRunSummary[]): { runs: MobileRunSummary[]; active: boolean } {
  const active = runs.filter((run) => isActiveStatus(run.status));
  const ended = runs.filter((run) => !isActiveStatus(run.status)).slice(0, RECENT_FINISHED);
  return { runs: [...active, ...ended], active: active.length > 0 };
}

export type HistoryFilter = "all" | "active" | "failed" | "finished";

export const HISTORY_FILTERS: { value: HistoryFilter; label: string }[] = [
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

export const filterRuns = (runs: readonly MobileRunSummary[], filter: HistoryFilter) => runs.filter(MATCHES[filter]);

export function historySummary(runs: readonly MobileRunSummary[], filter: HistoryFilter): string {
  if (filter !== "all") {
    return `${HISTORY_FILTERS.find((item) => item.value === filter)!.label} · ${formatCount(filterRuns(runs, filter).length)}`;
  }
  const active = filterRuns(runs, "active").length;
  return `${counted(runs.length, "run")}${active > 0 ? `, ${formatCount(active)} active` : ""}`;
}

export type HistoryRow = { type: "day"; key: string; title: string } | { type: "run"; key: string; run: MobileRunSummary; first: boolean; last: boolean };

/** Runs arrive newest first, so a heading starts wherever the day changes. */
export function historyRows(runs: readonly MobileRunSummary[], now: number): HistoryRow[] {
  const titles = runs.map((run) => dayGroupOf(new Date(run.endedAt ?? run.startedAt ?? now), new Date(now)));
  return runs.flatMap((run, at): HistoryRow[] => {
    const first = titles[at] !== titles[at - 1];
    const row: HistoryRow = { type: "run", key: run.id, run, first, last: titles[at] !== titles[at + 1] };
    return first ? [{ type: "day", key: `day:${run.id}`, title: titles[at]! }, row] : [row];
  });
}

export const needs = (permission: PhonePermission) => `Needs "${PHONE_PERMISSION_LABEL[permission]}".`;
export const AWAY = "Can't reach your PC.";
/** Why something the PC does can't be asked for now; null when it can. */
export const whyNot = (away: boolean, access: PhoneAccess, permission: PhonePermission): string | null =>
  away ? AWAY : access[permission] ? null : needs(permission);

/** As `whyNot`, for what can wait on this phone until the PC is back: then it goes by what the PC allowed when it last answered. */
export function whyNotQueued(away: boolean, access: PhoneAccess, mayDo: readonly PhonePermission[] | null, permission: PhonePermission): string | null {
  if (!away) return access[permission] ? null : needs(permission);
  return mayDo === null || mayDo.includes(permission) ? null : needs(permission);
}

export const retriedMessage = (started = 0, skipped = 0) =>
  started === 0
    ? "Every failed account is already queued or running."
    : `Queued ${counted(started, "account")} again${skipped > 0 ? `, ${formatCount(skipped)} already active` : ""}.`;
export const stoppedMessage = (count = 0) => `Stopped ${counted(count, "run")}.`;
export const unqueuedMessage = (count = 0) => `Took ${counted(count, "run")} out of the queue.`;
/** For updates the phone does itself. */
export const updatedHereMessage = (started = 0, skipped = 0) =>
  started === 0
    ? "This phone is updating them already."
    : `Updating ${counted(started, "account")} on this phone${skipped > 0 ? `, skipped ${formatCount(skipped)}` : ""}, one after another. Follow them in History.`;
export const updatedAllMessage = (started = 0, skipped = 0) =>
  started === 0
    ? "Every account is already queued or running."
    : `Queued ${counted(started, "account")}${skipped > 0 ? `, skipped ${formatCount(skipped)}` : ""}. Follow them in History.`;

/**
 * How this phone can stop a run: any run with "Can manage runs", or its own with "Can start downloads". Null when
 * it can't, or there is nothing to stop.
 */
export function stopMethod(run: MobileRunSummary, access: PhoneAccess): "manage" | "own" | null {
  if (!isActiveStatus(run.status) || run.status === "stopping") return null;
  if (access.canManageRuns) return "manage";
  return access.canDownload && run.remote ? "own" : null;
}

export const stopLabel = (run: MobileRunSummary) => (run.status === "queued" ? "Cancel" : "Stop");

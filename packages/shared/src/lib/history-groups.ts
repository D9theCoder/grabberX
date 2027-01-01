import { formatCount } from "./format";
import type { Run } from "./spec";

const DAY_MS = 86_400_000;

function daysAgo(at: Date, now: Date): number {
  const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  return Math.round((day(now) - day(at)) / DAY_MS);
}

/** The heading a run sits under in History. */
export function dayGroupOf(at: Date, now: Date): string {
  const days = daysAgo(at, now);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return days < 7 ? "Earlier this week" : at.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

/** The clock time for the last two days, the weekday for this week, then the date. */
export function timeLabel(at: Date, now: Date): string {
  const days = daysAgo(at, now);
  if (days <= 1) return at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return at.toLocaleDateString("en-US", days < 7 ? { weekday: "short" } : { month: "short", day: "numeric" });
}

/** One day, always with its year: "Nov 20, 2026". */
export function dayLabel(at: Date): string {
  return at.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** One moment: "Dec 10, 09:14", with the year when it is another one. */
export function momentLabel(at: Date, now: Date): string {
  const day = at.getFullYear() === now.getFullYear() ? at.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : dayLabel(at);
  return `${day}, ${at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}

/** What clearing History asks first, in both apps. */
export const CLEAR_HISTORY_BODY =
  "Every run that is over is deleted with its log: done, failed, stopped, interrupted and sign-in needed. Runs still going or waiting stay, and so do your downloaded files.";

export function clearedText({ removed, kept = 0 }: { removed: number; kept?: number }): string {
  const runs = (count: number) => `${formatCount(count)} ${count === 1 ? "run" : "runs"}`;
  const cleared = removed === 0 ? "" : `Cleared ${runs(removed)}. `;
  if (kept > 0) return `${cleared}${runs(kept)} couldn't be deleted, as Windows is still using the record. Try again in a moment.`;
  return cleared ? `${cleared}Downloaded files stay.` : "There was nothing to clear.";
}

export function runSummary(run: Omit<Run, "steps" | "progress">): { text: string; tone: "default" | "danger" } {
  const plain = (text: string) => ({ text, tone: "default" as const });
  const danger = (text: string) => ({ text, tone: "danger" as const });
  const saved = `${formatCount(run.counts.saved)} saved`;
  const preview = run.spec.simulate ? "Preview" : "";
  switch (run.status) {
    case "queued":
      return plain("Queued");
    case "running":
    case "stopping":
      return plain(preview || `Downloading, ${saved}`);
    case "failed":
      if (run.errorKind === "auth") return danger("Sign-in needed");
      return danger(run.counts.saved > 0 ? `Failed after ${saved}` : "Failed");
    case "stopped":
      return plain(`Stopped, ${saved}`);
    case "interrupted":
      return plain("Interrupted");
    case "done":
      if (preview) return plain(preview);
      if (run.counts.failed > 0) return danger(`${saved}, ${formatCount(run.counts.failed)} failed`);
      return plain(run.counts.saved === 0 ? "Nothing new" : saved);
  }
}

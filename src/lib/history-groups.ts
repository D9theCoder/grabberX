import { formatCount } from "@/lib/format";
import type { Run } from "@/lib/spec";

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
  if (days < 7) return "Earlier this week";
  return at.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

/** The clock time for the last two days, the weekday for this week, then the date. */
export function timeLabel(at: Date, now: Date): string {
  const days = daysAgo(at, now);
  if (days <= 1) return at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (days < 7) return at.toLocaleDateString("en-US", { weekday: "short" });
  return at.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function runSummary(run: Omit<Run, "steps" | "progress">): { text: string; tone: "default" | "danger" } {
  const saved = `${formatCount(run.counts.saved)} saved`;
  const preview = run.spec.simulate ? "Preview" : "";
  switch (run.status) {
    case "queued":
      return { text: "Queued", tone: "default" };
    case "running":
    case "stopping":
      return { text: preview || `Downloading, ${saved}`, tone: "default" };
    case "failed":
      if (run.errorKind === "auth") return { text: "Sign-in needed", tone: "danger" };
      return { text: run.counts.saved > 0 ? `Failed after ${saved}` : "Failed", tone: "danger" };
    case "stopped":
      return { text: `Stopped, ${saved}`, tone: "default" };
    case "interrupted":
      return { text: "Interrupted", tone: "default" };
    case "done":
      if (preview) return { text: preview, tone: "default" };
      if (run.counts.failed > 0) return { text: `${saved}, ${formatCount(run.counts.failed)} failed`, tone: "danger" };
      return { text: run.counts.saved === 0 ? "Nothing new" : saved, tone: "default" };
  }
}

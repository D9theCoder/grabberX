import { formatCount } from "@grabberx/shared/lib/format";
import { progressFraction } from "@grabberx/shared/lib/progress";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import type { Run } from "@grabberx/shared/lib/spec";

/** What Windows shows of the downloads the user started: a bar on the taskbar, and one notice when all of them ended. */

/** Automatic updates have a notice of their own, a preview downloads nothing, and what a phone started is told there. */
export const isOwnRun = (run: Pick<Run, "scheduled" | "remote" | "spec">): boolean => !run.scheduled && !run.remote && !run.spec.simulate;

/** How far the batch is, 0 to 1. Null while nothing says how much there is, and undefined with no batch at all. */
export function batchFraction(batch: readonly Run[]): number | null | undefined {
  if (!batch.some((run) => isActiveStatus(run.status))) return undefined;
  const parts = batch.map((run) => (isActiveStatus(run.status) ? progressFraction(run.progress, false) : 1));
  if (parts.every((part) => part === null)) return null;
  // In whole percent, so the shell hears of it a hundred times at most.
  return Math.floor((parts.reduce<number>((sum, part) => sum + (part ?? 0), 0) / parts.length) * 100) / 100;
}

const files = (count: number) => `${formatCount(count)} new ${count === 1 ? "file" : "files"}`;

/** The one notice for a batch that ended, or null when the user stopped all of it and knows. */
export function batchNotice(batch: readonly Run[]): string | null {
  const told = batch.filter((run) => run.status !== "stopped");
  if (told.length === 0) return null;
  const saved = told.reduce((sum, run) => sum + run.counts.saved, 0);
  const failed = told.filter((run) => run.status !== "done").length;
  const missed = told.reduce((sum, run) => sum + (run.status === "done" ? run.counts.failed : 0), 0);
  if (told.length === 1) {
    const name = folderNameFor(told[0]!.spec);
    if (failed) return `${name} failed${saved > 0 ? ` after ${files(saved)}` : ""}. Open History to see why.`;
    return `${name} finished: ${saved > 0 ? files(saved) : "nothing new"}${missed > 0 ? `, ${formatCount(missed)} couldn't be downloaded` : ""}.`;
  }
  const parts = [saved > 0 ? files(saved) : "nothing new"];
  if (failed > 0) parts.push(`${formatCount(failed)} failed`);
  if (missed > 0) parts.push(`${formatCount(missed)} ${missed === 1 ? "file" : "files"} couldn't be downloaded`);
  return `${formatCount(told.length)} downloads ended: ${parts.join(", ")}.`;
}

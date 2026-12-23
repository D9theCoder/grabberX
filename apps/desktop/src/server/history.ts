import "server-only";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import type { Run } from "@grabberx/shared/lib/spec";
import { runQueue } from "@/server/run-queue";
import { clearFinishedRuns, deleteRun, getRun, listRuns } from "@/server/store";
import type { ClearedHistory } from "@/server/store";

/**
 * Run records on disk are written when a run changes status, not on every file, so an active run's
 * counts there stay at 0 until it ends. The queue holds the live copy; prefer it while a run is active.
 */
export async function listRunsLive(): Promise<Run[]> {
  await runQueue.whenReady();
  let runs = await listRuns();
  const live = new Map(runQueue.list().map((run) => [run.id, run]));
  // A record that says "running" with nothing behind it would say so for good.
  if (runs.some((run) => isActiveStatus(run.status) && !live.has(run.id))) {
    // Another process's runs stay as they were read.
    if (await runQueue.endLost()) runs = await listRuns();
  }
  return runs.map((run) => live.get(run.id) ?? run);
}

export async function getRunLive(id: string): Promise<Run | undefined> {
  await runQueue.whenReady();
  return runQueue.get(id) ?? (await getRun(id));
}

/** Everything in History but what is really going or waiting: done, failed, stopped, cut off and sign-in needed. */
export async function clearHistory(): Promise<ClearedHistory> {
  await runQueue.endLost();
  return clearFinishedRuns();
}

/** False when the run is still going, isn't there, or Windows didn't let its record go. */
export async function deleteFromHistory(id: string): Promise<boolean> {
  await runQueue.endLost();
  return deleteRun(id);
}

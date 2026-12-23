import "server-only";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import type { JobSpec, Run } from "@grabberx/shared/lib/spec";
import { runAgainSpec, runsForFolder } from "@/lib/update-spec";
import { readArchiveTip } from "@/server/archive";
import { peekAccountMarks } from "@/server/gallery-state";
import { runQueue } from "@/server/run-queue";
import { prepareRunSpec } from "@/server/run-request";
import { getRun, getSettings, isValidRunId, listRuns } from "@/server/store";

/**
 * The run commands the desktop Server Actions and the phone's gateway share. They never call `revalidatePath`: the
 * gateway answers outside a Next request, and the desktop actions do that themselves.
 */

/** The spec a "Run again" of `id` queues (`runAgainSpec`). */
export async function prepareRunAgain(
  id: string,
  options?: { freshCutoff?: boolean },
): Promise<{ ok: true; spec: JobSpec } | { ok: false; error: string }> {
  if (typeof id !== "string" || !isValidRunId(id)) return { ok: false, error: "That run doesn't exist." };
  const previous = await getRun(id);
  if (!previous) return { ok: false, error: "That run isn't in history any more." };
  // Its folder name belongs to another account now: running it again would download this one into that folder.
  if (previous.folderRetired) return { ok: false, error: `The folder ${folderNameFor(previous.spec)} belongs to another account now, so this run can't be run again.` };

  const folder = folderNameFor(previous.spec);
  const [settings, runs, { gap }] = await Promise.all([getSettings(), listRuns(Number.MAX_SAFE_INTEGER), peekAccountMarks(folder)]);
  const archiveTip = await readArchiveTip(settings.mediaRoot, folder).catch(() => undefined);
  const prepared = prepareRunSpec(runAgainSpec(previous, runsForFolder(folder, runs), { archiveTip, gap, freshCutoff: options?.freshCutoff }));
  return prepared.ok ? { ok: true, spec: prepared.spec } : { ok: false, error: prepared.error };
}

/** The latest failed run of each account (or of the runs named), newest first. */
export function failedRunTargets(runs: readonly Run[], runIds?: readonly string[]): Run[] {
  const idSet = runIds && runIds.length > 0 ? new Set(runIds) : null;
  const seenFolders = new Set<string>();
  return runs.filter((run) => {
    if (run.status !== "failed" || run.folderRetired) return false;
    if (idSet && !idSet.has(run.id)) return false;
    const key = folderNameFor(run.spec).toLowerCase();
    if (seenFolders.has(key)) return false;
    seenFolders.add(key);
    return true;
  });
}

/**
 * Queues the failed accounts again with a fresh cutoff, skipping any account that is already queued or running.
 * `null` when there was nothing to retry.
 */
export async function retryFailedRuns(
  runIds: readonly string[] | undefined,
  options: { remote?: boolean } = {},
): Promise<{ started: number; skipped: number } | null> {
  const targets = failedRunTargets(await listRuns(Number.MAX_SAFE_INTEGER), runIds);
  if (targets.length === 0) return null;
  let started = 0;
  let skipped = 0;
  for (const run of targets) {
    if (runQueue.findActive(folderNameFor(run.spec))) {
      skipped += 1;
      continue;
    }
    const prepared = await prepareRunAgain(run.id, { freshCutoff: true });
    if (!prepared.ok) {
      skipped += 1;
      continue;
    }
    try {
      await runQueue.enqueue(prepared.spec, options);
      started += 1;
    } catch (error) {
      console.error("grabberX: could not queue a failed run again.", error);
      skipped += 1;
    }
  }
  return { started, skipped };
}

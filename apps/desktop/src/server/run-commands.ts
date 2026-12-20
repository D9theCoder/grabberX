import "server-only";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import type { JobSpec, Run } from "@grabberx/shared/lib/spec";
import { cutoffOf, cutoffSiteOf, tipForSpec } from "@grabberx/shared/lib/twitter-id";
import { readArchiveTip } from "@/server/archive";
import { runQueue } from "@/server/run-queue";
import { prepareRunSpec } from "@/server/run-request";
import { getRun, getSettings, isValidRunId, listRuns } from "@/server/store";

/**
 * The run commands the desktop Server Actions and the phone's gateway share. They never call `revalidatePath`: the
 * gateway answers outside a Next request, and the desktop actions do that themselves.
 */

/** The spec a "Run again" of `id` queues: the recorded one, with an incremental cutoff brought up to date. */
export async function prepareRunAgain(
  id: string,
  options?: { freshCutoff?: boolean },
): Promise<{ ok: true; spec: JobSpec } | { ok: false; error: string }> {
  if (typeof id !== "string" || !isValidRunId(id)) return { ok: false, error: "That run doesn't exist." };
  const previous = await getRun(id);
  if (!previous) return { ok: false, error: "That run isn't in history any more." };
  // Its folder name belongs to another account now: running it again would download this one into that folder.
  if (previous.folderRetired) return { ok: false, error: `The folder ${folderNameFor(previous.spec)} belongs to another account now, so this run can't be run again.` };

  let spec = previous.spec;
  // Re-running an incremental update replays a cutoff from weeks ago unless it is read again from the archive.
  const shouldRefreshCutoff =
    !spec.simulate &&
    !spec.postId &&
    cutoffSiteOf(spec) !== null &&
    (options?.freshCutoff === true || (options?.freshCutoff !== false && Boolean(cutoffOf(spec))));
  if (shouldRefreshCutoff) {
    const settings = await getSettings().catch(() => undefined);
    if (settings) {
      const tip = await readArchiveTip(settings.mediaRoot, folderNameFor(spec)).catch(() => undefined);
      const newest = tipForSpec(spec, tip);
      if (newest) spec = { ...spec, advanced: { ...spec.advanced, sincePostId: newest } };
    }
  }
  const prepared = prepareRunSpec(spec);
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

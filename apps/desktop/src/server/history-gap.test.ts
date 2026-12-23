import { beforeEach, describe, expect, it } from "vitest";
import type { JobSpec, Run, RunStatus } from "@grabberx/shared/lib/spec";
import { buildUpdateSpec, folderKey } from "@/lib/update-spec";
import { readArchiveTip } from "@/server/archive";
import { settleFolderSources } from "@/server/folder-site";
import { returnAccountState, takeAccountState } from "@/server/gallery-state";
import { prepareRunAgain } from "@/server/run-commands";
import { clearFinishedRuns, deleteRun, listRuns, pruneRuns, saveRun } from "@/server/store";
import { fileSandbox, jobSpec, putArchive, runOf, settingsOf } from "@/test/kit";

const box = fileSandbox();
const FINISHED = "2120000000000000000";
const NEWEST = "2125000000000000000";

async function record(day: string, status: RunStatus, saved: number, advanced: Partial<JobSpec["advanced"]> = {}, extra: Partial<Run> = {}): Promise<Run> {
  const run = runOf(`2026-12-${day}T09-00-00_alice`, jobSpec({ account: "alice" }, advanced), { status, counts: { saved, skipped: 0, failed: 0 }, ...extra });
  await saveRun(run);
  return run;
}

/** What Update would stop at now, from the files on the disk. */
async function nextUpdate() {
  const runs = await listRuns(Number.MAX_SAFE_INTEGER);
  const from = (await settleFolderSources(box.media, ["alice"], runs)).get(folderKey("alice"));
  const plan = buildUpdateSpec("alice", { folder: "alice", layout: "byType" }, runs, settingsOf({ mediaRoot: box.media }), { archiveTip: await readArchiveTip(box.media, "alice"), from });
  if (!plan.ok) throw new Error(plan.error);
  const { sincePostId, abortAfterSkipped } = plan.data.spec.advanced;
  return { sincePostId, abortAfterSkipped };
}

const EVERYTHING = { sincePostId: undefined, abortAfterSkipped: undefined };

// The rule itself is tried in lib/update-model.property.test.ts; this is what carries it from file to file.
describe("posts a download left out", () => {
  beforeEach(async () => {
    await clearFinishedRuns();
    await takeAccountState("alice").then(() => returnAccountState("alice", { albums: [] }));
    await putArchive(box.media, "alice", [`twitter${FINISHED}_0_1`, `twitter${NEWEST}_0_1`]).catch(() => {});
  });

  it.each([
    ["is cleared", () => clearFinishedRuns()],
    ["reaches its limit", async () => {
      await saveRun(runOf("2026-12-20T09-00-00_bob", jobSpec({ account: "bob" })));
      return pruneRuns(1);
    }],
    ["loses that one run", () => deleteRun("2026-12-10T09-00-00_alice")],
  ])("are still looked for after the history %s", async (_how, forget) => {
    await record("10", "stopped", 5);
    expect(await nextUpdate()).toEqual(EVERYTHING);
    await forget();
    expect(await nextUpdate()).toEqual(EVERYTHING);
    await record("21", "done", 3);
    expect(await nextUpdate()).toEqual({ sincePostId: NEWEST, abortAfterSkipped: 20 });
  });

  it("are what a further run goes back for, no further down than the last finished one, until the folder is deleted", async () => {
    await record("09", "done", 5, {}, { newestPostId: FINISHED });
    await record("10", "interrupted", 0, { sincePostId: FINISHED, abortAfterSkipped: 20 });
    expect(await nextUpdate()).toEqual({ sincePostId: FINISHED, abortAfterSkipped: undefined });
    await clearFinishedRuns();
    expect(await nextUpdate()).toEqual({ sincePostId: FINISHED, abortAfterSkipped: undefined });

    await record("09", "done", 5, {}, { newestPostId: FINISHED });
    const failed = await record("10", "failed", 5, { sincePostId: "2119000000000000000", abortAfterSkipped: 20 });
    for (const options of [undefined, { freshCutoff: true }]) {
      const again = await prepareRunAgain(failed.id, options);
      expect(again.ok && again.spec.advanced).toMatchObject({ sincePostId: FINISHED });
      expect(again.ok && again.spec.advanced.abortAfterSkipped).toBeUndefined();
    }

    await record("09", "done", 5, {}, { newestPostId: FINISHED });
    const before = await nextUpdate();
    const taken = await takeAccountState("alice");
    expect(await nextUpdate()).toEqual(EVERYTHING);
    await returnAccountState("alice", taken);
    expect(await nextUpdate()).toEqual(before);
  });
});

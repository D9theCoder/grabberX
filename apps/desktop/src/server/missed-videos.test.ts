import { rename, rm } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { buildUpdateSpec, folderKey } from "@/lib/update-spec";
import { readArchiveTip } from "@/server/archive";
import { settleFolderSources } from "@/server/folder-site";
import { lookForMissedVideos } from "@/server/missed-videos";
import { listRuns, saveRun, saveSettings } from "@/server/store";
import { fileSandbox, jobSpec, putArchive, runOf, settingsOf } from "@/test/kit";

const box = fileSandbox();
const NEWEST = "2125000000000000000";

/** Where the next update of an account would stop. */
async function stopOf(account: string) {
  const runs = await listRuns(Number.MAX_SAFE_INTEGER);
  const from = (await settleFolderSources(box.media, [account], runs)).get(folderKey(account));
  const plan = buildUpdateSpec(account, { folder: account, layout: "byType" }, runs, settingsOf({ mediaRoot: box.media }), { archiveTip: await readArchiveTip(box.media, account), from });
  if (!plan.ok) throw new Error(plan.error);
  return plan.data.spec.advanced.sincePostId;
}

// That such an update leaves nothing out is a rule of lib/update-model.property.test.ts.
describe("the videos an older gallery-dl passed over", () => {
  beforeAll(async () => {
    await putArchive(box.media, "alice", [`twitter${NEWEST}_0_1`]);
    await putArchive(box.media, "carol", ["instagram3500000000000000000"]);
    await saveRun(runOf("2026-12-10T09-00-00_alice", jobSpec({ account: "alice" }), { counts: { saved: 1, skipped: 0, failed: 0 }, newestPostId: NEWEST }));
    await saveRun(runOf("2026-12-10T09-00-00_carol", jobSpec({ site: "instagram", account: "carol" }), { counts: { saved: 1, skipped: 0, failed: 0 }, newestPostId: "3500000000000000000" }));
  });

  it("are looked for once in each X account, and not before the library is there", async () => {
    expect(await stopOf("alice")).toBe(NEWEST);
    const carols = await stopOf("carol");
    expect(carols).toBeDefined();

    await saveSettings({ mediaRoot: box.media });
    await lookForMissedVideos(new Date("2026-12-11T09:00:00Z"));
    expect(await stopOf("alice")).toBeUndefined();
    expect(await stopOf("carol")).toBe(carols);

    await saveRun(runOf("2026-12-12T09-00-00_alice", jobSpec({ account: "alice" }), { counts: { saved: 3, skipped: 1, failed: 0 }, newestPostId: NEWEST }));
    expect(await stopOf("alice")).toBe(NEWEST);
    await lookForMissedVideos(new Date("2026-12-13T09:00:00Z"));
    expect(await stopOf("alice")).toBe(NEWEST);

    // A drive that wasn't connected at the first start.
    await rm(`${box.home}/repairs.json`);
    await rename(box.media, `${box.media}-away`);
    await lookForMissedVideos(new Date("2026-12-14T09:00:00Z"));
    await rename(`${box.media}-away`, box.media);
    await lookForMissedVideos(new Date("2026-12-15T09:00:00Z"));
    expect(await stopOf("alice")).toBeUndefined();
  });
});

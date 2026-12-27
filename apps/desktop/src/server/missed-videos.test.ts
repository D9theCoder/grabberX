import { rename, rm } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { buildUpdateSpec, folderKey } from "@/lib/update-spec";
import { readArchiveTip } from "@/server/archive";
import { settleFolderSources } from "@/server/folder-site";
import { lookForMissedTikToks, lookForMissedVideos } from "@/server/missed-videos";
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

describe("the TikTok posts older versions passed over", () => {
  it("are looked for once, in the accounts whose history shows any", async () => {
    const [old, newest] = ["7690000000000000001", "7700000000000000001"];
    for (const [account, failed] of [["dora", 0], ["erin", 2]] as const) {
      await putArchive(box.media, account, [`tiktok${old}_0_`, `tiktok${newest}_0_`]);
      await saveRun(runOf(`2026-12-20T09-00-00_${account}`, jobSpec({ site: "tiktok", account }), { counts: { saved: 2, skipped: 0, failed }, newestPostId: newest }));
    }
    await lookForMissedTikToks(new Date("2026-12-28T09:00:00Z"));
    expect(await stopOf("dora")).toBe(newest);
    expect(await stopOf("erin")).toBeUndefined();
    // The new reader notes down what it couldn't get, so a download that failed at a post changes nothing any more.
    await saveRun(runOf("2026-12-28T10-00-00_erin", jobSpec({ site: "tiktok", account: "erin" }), { counts: { saved: 1, skipped: 2, failed: 1 }, newestPostId: newest }));
    await lookForMissedTikToks(new Date("2026-12-29T09:00:00Z"));
    expect(await stopOf("erin")).toBe(newest);
  });
});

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

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CAUGHT_UP_AFTER } from "@/lib/folder-source";
import { buildUpdateSpec, folderKey } from "@/lib/update-spec";
import { planAccountSplit, splitAccountFolder } from "@/server/account-split";
import { readArchiveTip, writeArchiveFile } from "@/server/archive";
import { resolveDownloadFolder, settleFolderSources } from "@/server/folder-site";
import { accountSite, getAccountMarks, renameAccountState } from "@/server/gallery-state";
import { getOfflineIndexSnapshot } from "@/server/offline";
import { phoneAccounts } from "@/server/phone-sync";
import { clearFinishedRuns, deleteRun, getSettings, listRuns, pruneRuns, renameFolderInRuns, saveRun } from "@/server/store";
import { fileSandbox, put } from "@/test/kit";
import { DEFAULT_ADVANCED } from "@grabberx/shared/lib/spec";
import type { JobSpec, Run, SiteId } from "@grabberx/shared/lib/spec";

const box = fileSandbox();

function runOf(id: string, site: SiteId, account: string, day: number, over: Partial<JobSpec> = {}): Run {
  const startedAt = new Date(Date.UTC(2026, 0, day)).toISOString();
  return {
    id,
    spec: { site, account, media: "all", layout: { kind: "byType" }, advanced: { ...DEFAULT_ADVANCED }, simulate: false, ...over },
    steps: [],
    stepIndex: 0,
    status: "done",
    startedAt,
    endedAt: startedAt,
    counts: { saved: 1, skipped: 0, failed: 0 },
  };
}

/** What 1.2.11 queued for a folder with no runs left: X's account of that name, with no saved post to go on from. */
const guess = (id: string, folder: string, day: number) => runOf(id, "x", folder, day, { advanced: { ...DEFAULT_ADVANCED, abortAfterSkipped: CAUGHT_UP_AFTER } });

const IG = "instagram3400000000000000001";
const X = "twitter1800000000000000001_1";

async function account(folder: string, entries: string[]) {
  if (entries.includes(IG)) await put(box.media, `${folder}/Image/3400000000000000001.jpg`, "ig");
  if (entries.includes(X)) await put(box.media, `${folder}/Image/1800000000000000001_1.jpg`, "x");
  await mkdir(join(box.media, folder), { recursive: true });
  await writeArchiveFile(join(box.media, folder, "archive.sqlite3"), entries);
}

/** What an update of the folder would do now, as the scheduler, Update and Check for updates build it. */
async function update(folder: string) {
  const [settings, runs, archiveTip] = await Promise.all([getSettings(), listRuns(1000), readArchiveTip(box.media, folder)]);
  const from = (await settleFolderSources(box.media, [folder], runs)).get(folderKey(folder));
  return buildUpdateSpec(folder, { folder, layout: "byType" }, runs, settings, { archiveTip, from });
}

describe("whose account a folder is", () => {
  it("stays Instagram's when its runs have left the history", async () => {
    await account("ana", [IG]);
    await saveRun(runOf("a1", "instagram", "ana", 1));
    await saveRun(runOf("b1", "x", "someone", 2));
    await pruneRuns(1);
    expect((await listRuns(100)).map((run) => run.id)).toEqual(["b1"]);
    expect(await update("ana")).toMatchObject({
      ok: true,
      data: { spec: { site: "instagram", account: "ana", advanced: { sincePostId: "3400000000000000001" } } },
    });
    expect((await phoneAccounts()).find(({ folder }) => folder === "ana")?.spec).toMatchObject({ site: "instagram", account: "ana" });
  });

  it("remembers an account its folder isn't named after, through a rename and a cleared history", async () => {
    await account("photos", [IG]);
    await saveRun(runOf("p1", "instagram", "real.handle", 1, { folder: "photos" }));
    await renameFolderInRuns("photos", "pictures");
    await renameAccountState("photos", "pictures");
    await account("pictures", [IG]);
    await clearFinishedRuns();
    expect(await update("pictures")).toMatchObject({ ok: true, data: { spec: { site: "instagram", account: "real.handle", folder: "pictures" } } });
  });

  it("keeps it when the last run is deleted by hand", async () => {
    await account("lone", [IG]);
    await saveRun(runOf("l1", "instagram", "lone.wolf", 1, { folder: "lone" }));
    expect(await deleteRun("l1")).toBe(true);
    expect((await getAccountMarks("lone")).source).toEqual({ site: "instagram", account: "lone.wolf" });
  });

  it("reads it off the archive where nothing was remembered, and says it assumed the name", async () => {
    await account("old", [IG]);
    expect(await update("old")).toMatchObject({ ok: true, data: { assumedSite: "instagram", spec: { site: "instagram", account: "old" } } });
  });

  it("asks rather than guess where the folder's name isn't the account's", async () => {
    for (const folder of ["eve_instagram", "instagram.com_eve", "instagram_posts"]) {
      await account(folder, [IG]);
      expect(await update(folder), folder).toMatchObject({ ok: false });
    }
    // Files of a site the archive can't name are no sign of X.
    await account("artist", ["danbooru123"]);
    expect(await update("artist")).toMatchObject({ ok: false });
  });

  it("asks rather than take a folder for X when its archive is gone or can't be read", async () => {
    await mkdir(join(box.media, "bare"), { recursive: true });
    await put(box.media, "torn/archive.sqlite3", "not a database");
    for (const folder of ["bare", "torn"]) expect(await update(folder), folder).toMatchObject({ ok: false });
  });

  it("leaves an X account alone whose first run on record met files it had", async () => {
    await account("rex", [IG, X]);
    const first = guess("r1", "rex", 1);
    await saveRun({ ...first, counts: { ...first.counts, skipped: 20 } });
    await saveRun(runOf("r2", "instagram", "rex", 2));
    expect(await update("rex")).toMatchObject({ ok: true, data: { spec: { site: "x", account: "rex" } } });
  });

  it("goes back to Instagram after an update took the folder for X", async () => {
    await account("mia", [IG]);
    await accountSite("mia", "x");
    // The guess found nobody, or an X account with nothing to save.
    await saveRun(guess("m1", "mia", 5));
    expect(await update("mia")).toMatchObject({ ok: true, data: { spec: { site: "instagram", account: "mia" } } });
    expect(await accountSite("mia", "x")).toBe("instagram");

    // The X account exists, and its files are among Instagram's now.
    await account("mia", [IG, X]);
    await saveRun({ ...runOf("m2", "x", "mia", 6), scheduled: true });
    expect(await update("mia")).toMatchObject({ ok: true, data: { spec: { site: "instagram", account: "mia" } } });
    const listed = (await getOfflineIndexSnapshot()).accounts.find(({ folder }) => folder === "mia");
    expect(listed?.site).toBe("instagram");

    const plan = await planAccountSplit("mia");
    expect(plan).toMatchObject({ ok: true, data: { groups: [{ site: "instagram", folder: "mia", keep: true }, { site: "x", folder: "mia_x", keep: false, runs: 2 }] } });
    expect((await splitAccountFolder("mia")).ok).toBe(true);
    expect(await update("mia")).toMatchObject({ ok: true, data: { spec: { site: "instagram", account: "mia" } } });
    expect(await update("mia_x")).toMatchObject({ ok: true, data: { spec: { site: "x", account: "mia", folder: "mia_x" } } });
    // Both know whose they are without any run.
    await clearFinishedRuns();
    expect(await update("mia")).toMatchObject({ ok: true, data: { spec: { site: "instagram", account: "mia" } } });
    expect(await update("mia_x")).toMatchObject({ ok: true, data: { spec: { site: "x", account: "mia", folder: "mia_x" } } });
  });

  it("goes by the first site of a folder the user filled from two, whichever ran last, and stays with it", async () => {
    await account("two", [IG, X]);
    await saveRun(runOf("t1", "x", "two", 1));
    await saveRun(runOf("t2", "instagram", "two", 2));
    expect(await update("two")).toMatchObject({ ok: true, data: { spec: { site: "x" } } });
    // X's own runs leave the history, Instagram's stay.
    await deleteRun("t1");
    expect(await update("two")).toMatchObject({ ok: true, data: { spec: { site: "x", account: "two" } } });
  });

  it("forgets it once another account's files are in the folder instead", async () => {
    await account("swap", [IG]);
    await saveRun(runOf("s1", "instagram", "swap", 1));
    await update("swap");
    // Deleted in Explorer, then downloaded from X.
    await writeArchiveFile(join(box.media, "swap/archive.sqlite3"), [X]);
    await saveRun(runOf("s2", "x", "swap", 2));
    expect(await update("swap")).toMatchObject({ ok: true, data: { spec: { site: "x", account: "swap" } } });
  });

  it("keeps an unreadable archive from undoing what was settled", async () => {
    await account("held", [IG]);
    await saveRun(runOf("h1", "instagram", "held", 1));
    await update("held");
    await put(box.media, "held/archive.sqlite3", "not a database");
    await clearFinishedRuns();
    await saveRun(guess("h2", "held", 3));
    expect(await update("held")).toMatchObject({ ok: true, data: { spec: { site: "instagram", account: "held" } } });
  });
});

describe("one post's link", () => {
  const link = (folder?: string) => ({ site: "url" as const, account: "https://www.instagram.com/zoe/p/abc/", ...(folder ? { folder } : {}) });

  it("doesn't go into another site's account of the same name", async () => {
    await account("zoe", [X]);
    await saveRun(runOf("z1", "x", "zoe", 1));
    const runs = await listRuns(100);
    expect(await resolveDownloadFolder(link("zoe"), box.media, runs)).toMatchObject({ ok: true, folder: "zoe_instagram" });
    expect(await resolveDownloadFolder(link("my_own_pick"), box.media, runs)).toMatchObject({ ok: true, folder: "my_own_pick" });
    await account("zoe", [IG]);
    expect(await resolveDownloadFolder(link("zoe"), box.media, [])).toMatchObject({ ok: true, folder: "zoe" });
  });
});

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CAUGHT_UP_AFTER } from "@/lib/folder-source";
import { buildUpdateSpec, folderKey } from "@/lib/update-spec";
import { planAccountSplit, splitAccountFolder } from "@/server/account-split";
import { readArchiveTip, writeArchiveFile } from "@/server/archive";
import { resolveDownloadFolder, settleFolderSources } from "@/server/folder-site";
import { accountSite, getAccountMarks, rememberSources, renameAccountState } from "@/server/gallery-state";
import { getOfflineIndexSnapshot } from "@/server/offline";
import { phoneAccounts } from "@/server/phone-sync";
import { clearFinishedRuns, deleteRun, getSettings, listRuns, pruneRuns, renameFolderInRuns, saveRun, saveSettings } from "@/server/store";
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
  it("stays Instagram's when its runs were deleted by hand or have left the history", async () => {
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

    await account("lone", [IG]);
    await saveRun(runOf("l1", "instagram", "lone.wolf", 1, { folder: "lone" }));
    expect(await deleteRun("l1")).toBe(true);
    expect((await getAccountMarks("lone")).source).toEqual({ site: "instagram", account: "lone.wolf" });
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

  it("reads it off the archive, and asks rather than guess where that doesn't settle it", async () => {
    await account("old", [IG]);
    expect(await update("old")).toMatchObject({ ok: true, data: { assumedSite: "instagram", spec: { site: "instagram", account: "old" } } });

    for (const folder of ["eve_instagram", "instagram.com_eve", "instagram_posts"]) {
      await account(folder, [IG]);
      expect(await update(folder), folder).toMatchObject({ ok: false });
    }
    // Files of a site the archive can't name are no sign of X.
    await account("artist", ["danbooru123"]);
    expect(await update("artist")).toMatchObject({ ok: false });

    await mkdir(join(box.media, "bare"), { recursive: true });
    await put(box.media, "torn/archive.sqlite3", "not a database");
    for (const folder of ["bare", "torn"]) expect(await update(folder), folder).toMatchObject({ ok: false });
  });

  it("leaves an X account alone, and goes back to Instagram after an update took the folder for X", async () => {
    await account("rex", [IG, X]);
    const first = guess("r1", "rex", 1);
    await saveRun({ ...first, counts: { ...first.counts, skipped: 20 } });
    await saveRun(runOf("r2", "instagram", "rex", 2));
    expect(await update("rex")).toMatchObject({ ok: true, data: { spec: { site: "x", account: "rex" } } });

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

  it("goes by the first site of a folder filled from two, and forgets it once another account's files are there instead", async () => {
    await account("two", [IG, X]);
    await saveRun(runOf("t1", "x", "two", 1));
    await saveRun(runOf("t2", "instagram", "two", 2));
    expect(await update("two")).toMatchObject({ ok: true, data: { spec: { site: "x" } } });
    // X's own runs leave the history, Instagram's stay.
    await deleteRun("t1");
    expect(await update("two")).toMatchObject({ ok: true, data: { spec: { site: "x", account: "two" } } });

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

describe("a TikTok account", () => {
  const TT = "tiktok7300000000000000001_1_v1";
  const page = (name: string) => `https://www.tiktok.com/@${name}`;
  const named = (account: string, folder?: string) => ({ site: "tiktok" as const, account, ...(folder ? { folder } : {}) });
  const video = (name: string, folder?: string) => ({ site: "url" as const, account: `${page(name)}/video/7300000000000000001`, ...(folder ? { folder } : {}) });

  it("gets a folder of its plain username, and one of its videos goes there too", async () => {
    expect(await resolveDownloadFolder(named("fresh"), box.media, [])).toMatchObject({ ok: true, folder: "fresh" });
    expect(await resolveDownloadFolder(video("fresh"), box.media, [])).toMatchObject({ ok: true, folder: "fresh" });
  });

  it("goes on in the folder it had as a pasted link, and is updated there as TikTok's", async () => {
    await account("tiktok.com__olga", [TT]);
    await saveRun(runOf("o1", "url", page("olga"), 1));
    const runs = await listRuns(100);
    expect(runs.find(({ id }) => id === "o1")?.spec).toMatchObject({ site: "tiktok", account: "olga", folder: "tiktok.com__olga" });
    expect(await resolveDownloadFolder(named("olga"), box.media, runs)).toMatchObject({ ok: true, folder: "tiktok.com__olga" });
    expect(await resolveDownloadFolder(video("olga"), box.media, runs)).toMatchObject({ ok: true, folder: "tiktok.com__olga" });
    // As a phone from before names it.
    expect(await resolveDownloadFolder(video("olga", "tiktok.com__olga"), box.media, runs)).toMatchObject({ ok: true, folder: "tiktok.com__olga" });
    expect(await resolveDownloadFolder(named("olga", "elsewhere"), box.media, runs)).toMatchObject({ ok: true, folder: "elsewhere" });
    expect(await update("tiktok.com__olga")).toMatchObject({ ok: true, data: { spec: { site: "tiktok", account: "olga", folder: "tiktok.com__olga" } } });
    await deleteRun("o1");
    expect(await update("tiktok.com__olga")).toMatchObject({ ok: true, data: { spec: { site: "tiktok", account: "olga", folder: "tiktok.com__olga" } } });
  });

  it("goes on in the folder of a link shared from a phone's browser too", async () => {
    await account("m.tiktok.com__otto", [TT]);
    await saveRun(runOf("o9", "url", "https://m.tiktok.com/@otto", 1));
    const runs = await listRuns(100);
    expect(await resolveDownloadFolder(named("otto"), box.media, runs)).toMatchObject({ ok: true, folder: "m.tiktok.com__otto" });
    expect(await resolveDownloadFolder(video("otto", "tiktok.com__otto"), box.media, runs)).toMatchObject({ ok: true, folder: "m.tiktok.com__otto" });
    expect(await update("m.tiktok.com__otto")).toMatchObject({ ok: true, data: { spec: { site: "tiktok", account: "otto", folder: "m.tiktok.com__otto" } } });
  });

  it("stays in one folder once that was renamed to the plain username", async () => {
    await account("rita", [TT]);
    await saveRun(runOf("r1", "url", page("rita"), 1, { folder: "rita" }));
    expect(await resolveDownloadFolder(named("rita"), box.media, await listRuns(100))).toMatchObject({ ok: true, folder: "rita" });
    expect(await update("rita")).toMatchObject({ ok: true, data: { spec: { site: "tiktok", account: "rita", folder: "rita" } } });
  });

  it("gets a folder beside another site's account of that name", async () => {
    await account("sam", [IG]);
    await saveRun(runOf("s9", "instagram", "sam", 1));
    expect(await resolveDownloadFolder(named("sam"), box.media, await listRuns(100))).toMatchObject({ ok: true, folder: "sam_tiktok" });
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

  it("puts one story beside its account's other files", async () => {
    const story = { site: "url" as const, account: "https://www.instagram.com/stories/nora/3400000000000000009/" };
    expect(await resolveDownloadFolder(story, box.media, [])).toMatchObject({ ok: true, folder: "nora" });
  });
});

describe("an account beside another one of its name", () => {
  const SITES: [SiteId, string, string][] = [
    ["instagram", "claude", IG],
    ["x", "claude", X],
    ["tiktok", "claude", "tiktok7300000000000000001_0_"],
    ["bluesky", "claude.bsky.social", "blueskydid:plc:abc_3kxyzabcdefgh_1"],
    ["pixiv", "12345", "pixiv90000001_p0"],
    ["reddit", "claude", "redditabc123_1"],
  ];
  const failed = (id: string, site: SiteId, account: string, day: number, over: Partial<JobSpec> = {}): Run => ({
    ...runOf(id, site, account, day, over),
    status: "failed",
    errorKind: "notFound",
    counts: { saved: 0, skipped: 0, failed: 1 },
    pausedAccount: true,
  });

  it.each(SITES)("%s: is updated by its username, with its runs, without them, and after its folder's name was asked for", async (site, name, entry) => {
    const other = site === "x" ? "instagram" : "x";
    const folder = `${name}_${site}`;
    await account(name, [other === "x" ? X : IG]);
    await saveRun(runOf("a0", other, name, 1));
    await account(folder, [entry]);
    await saveRun(runOf("b1", site, name, 2, { folder }));
    expect(await update(folder)).toMatchObject({ ok: true, data: { spec: { site, account: name, folder } } });

    // The Download page filled in the folder's name, the site knew nobody by it, and the account was paused.
    if (!folder.includes(".") || site === "bluesky") {
      await saveRun(failed("c2", site, folder, 3));
      await saveSettings({ pausedAccounts: [folder] });
      expect(await update(folder)).toMatchObject({ ok: true, data: { spec: { site, account: name, folder } } });
      expect((await getSettings()).pausedAccounts).toEqual([]);
    }

    await clearFinishedRuns();
    expect(await update(folder)).toMatchObject({ ok: true, data: { spec: { site, account: name, folder } } });
    expect((await phoneAccounts()).find((entry) => entry.folder === folder)?.spec).toMatchObject({ site, account: name });
  });

  it("heals a folder of which only the wrong download is left, and leaves a pause made later alone", async () => {
    await account("clara", [X]);
    await account("clara_instagram", [IG]);
    await saveRun(failed("w1", "instagram", "clara_instagram", 1));
    await saveSettings({ pausedAccounts: ["clara_instagram"] });
    expect(await update("clara_instagram")).toMatchObject({ ok: true, data: { spec: { site: "instagram", account: "clara", folder: "clara_instagram" }, assumedSite: "instagram" } });
    expect((await getSettings()).pausedAccounts).toEqual([]);
    await saveSettings({ pausedAccounts: ["clara_instagram"] });
    await update("clara_instagram");
    expect((await getSettings()).pausedAccounts).toEqual(["clara_instagram"]);
  });

  it("keeps a username that really ends in a site's name", async () => {
    await account("cats_instagram", [IG]);
    await saveRun(runOf("r1", "instagram", "cats_instagram", 1));
    expect(await update("cats_instagram")).toMatchObject({ ok: true, data: { spec: { account: "cats_instagram" } } });
    await account("cats", [X]);
    await clearFinishedRuns();
    expect(await update("cats_instagram")).toMatchObject({ ok: true, data: { spec: { account: "cats_instagram" } } });
    await saveRun(failed("r2", "instagram", "cats_instagram", 3));
    await account("dogs_x", [X]);
    await saveRun(failed("d1", "x", "dogs_x", 4));
    expect(await update("dogs_x")).toMatchObject({ ok: true, data: { spec: { account: "dogs_x" } } });
  });
});

describe("an account with a number", () => {
  it("keeps it once the history is gone, and is found in its album under a new username", async () => {
    await account("mia", [IG]);
    await saveRun(runOf("m1", "instagram", "mia", 1, { accountId: "77" }));
    expect(await update("mia")).toMatchObject({ ok: true, data: { spec: { account: "mia", accountId: "77" } } });
    // A run from before it was known doesn't lose it.
    await saveRun(runOf("m2", "instagram", "mia", 2));
    expect(await update("mia")).toMatchObject({ ok: true, data: { spec: { accountId: "77" } } });
    await saveRun(runOf("m3", "instagram", "mia.new", 3, { accountId: "77", folder: "mia" }));
    expect(await update("mia")).toMatchObject({ ok: true, data: { spec: { account: "mia.new", accountId: "77", folder: "mia" } } });
    await clearFinishedRuns();
    expect(await update("mia")).toMatchObject({ ok: true, data: { spec: { account: "mia.new", accountId: "77", folder: "mia" } } });

    const to = (name: string) => resolveDownloadFolder({ site: "instagram", account: name }, box.media, []);
    expect(await to("mia.new")).toMatchObject({ ok: true, folder: "mia" });
    expect(await resolveDownloadFolder({ site: "url", account: "https://www.instagram.com/stories/mia.new/3400000000000000009/" }, box.media, [])).toMatchObject({ ok: true, folder: "mia" });
    // Someone else called mia by now gets an album of their own.
    expect(await to("mia")).toMatchObject({ ok: true, folder: "mia_instagram" });
    expect((await phoneAccounts()).find(({ folder }) => folder === "mia")?.spec).toMatchObject({ account: "mia.new", accountId: "77" });
  });

  it("goes by the user's word over the runs before it, until a later run", async () => {
    await account("noa", [IG]);
    await saveRun(runOf("n1", "instagram", "noa", 1, { accountId: "5" }));
    await update("noa");
    await rememberSources([{ folder: "noa", source: { site: "instagram", account: "noa.renamed", id: "5", at: Date.UTC(2026, 0, 2) } }]);
    expect(await update("noa")).toMatchObject({ ok: true, data: { spec: { account: "noa.renamed", accountId: "5", folder: "noa" } } });
    await saveRun(runOf("n3", "instagram", "noa.again", 3, { accountId: "5", folder: "noa" }));
    expect(await update("noa")).toMatchObject({ ok: true, data: { spec: { account: "noa.again" } } });
  });
});

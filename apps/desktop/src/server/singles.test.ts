import { access, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_ADVANCED } from "@grabberx/shared/lib/spec";
import type { JobSpec, Run } from "@grabberx/shared/lib/spec";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import { buildUpdateSpec, holdsSingles } from "@/lib/update-spec";
import { readAllArchiveEntries, writeArchiveFile } from "@/server/archive";
import { detectFolderSites, resolveDownloadFolder, settleFolderSources } from "@/server/folder-site";
import { createAlbum, getAccountMarks, getAlbum, saveResume, setFavorites } from "@/server/gallery-state";
import { listAccounts } from "@/server/library";
import { renameAccountFolder, updateAccountFolder } from "@/server/library-commands";
import { getOfflineIndexSnapshot } from "@/server/offline/index";
import { dropEmptied, planTidy, settleSingle, tidySingles } from "@/server/singles";
import { singlesInfo } from "@/server/singles-list";
import { getRun, getSettings, listRuns, saveRun } from "@/server/store";
import { makeSandbox, put } from "@/test/kit";
import type { Sandbox } from "@/test/kit";

let box: Sandbox;
const exists = (path: string) => access(path).then(() => true, () => false);
const link = (name: string) => `https://example.com/videos/${name}`;

beforeEach(async () => {
  box = await makeSandbox();
  // In place of the real Recycle Bin.
  process.env.GATHER_TEST_RECYCLE_DIR = join(box.home, "bin");
  await mkdir(join(box.home, "bin"), { recursive: true });
});
afterEach(async () => {
  delete process.env.GATHER_TEST_RECYCLE_DIR;
  await box.remove();
});

function runOf(id: string, account: string, over: Partial<JobSpec> = {}, saved = 1): Run {
  const spec: JobSpec = { site: "url", account, media: "all", layout: { kind: "byType" }, advanced: { ...DEFAULT_ADVANCED }, simulate: false, ...over };
  return { id, spec, steps: [], stepIndex: 0, status: "done", startedAt: "2026-01-01T10:00:00.000Z", endedAt: "2026-01-01T10:01:00.000Z", exitCode: 0, counts: { saved, skipped: 0, failed: 0 } };
}

/** What a finished download leaves: the files, their archive entries and the record. */
async function downloaded(id: string, account: string, files: string[], over: Partial<JobSpec> = {}): Promise<Run> {
  const run = runOf(id, account, over, files.length);
  const folder = folderNameFor(run.spec);
  for (const file of files) await put(box.media, `${folder}/${file}`, `${id}-${file}`);
  await writeArchiveFile(join(box.media, folder, "archive.sqlite3"), files.map((file) => `page${id}${file}`));
  await saveRun(run);
  return run;
}

const archiveOf = (folder: string) => readAllArchiveEntries(join(box.media, folder, "archive.sqlite3"));

describe("a link that gave one file", () => {
  it("moves the file, its archive entry, its marks and its runs to Singles, and the folder goes", async () => {
    const run = await downloaded("r1", link("first-clip"), ["Video/first-clip.mp4"]);
    const own = folderNameFor(run.spec);
    await setFavorites(own, ["Video/first-clip.mp4"], true);
    await saveResume(own, "Video/first-clip.mp4", 5, 60);
    const album = await createAlbum("Best", [{ account: own, key: "Video/first-clip.mp4" }]);

    expect(await settleSingle(run)).toBe("Singles");
    await saveRun({ ...run, spec: { ...run.spec, folder: "Singles" } });
    await dropEmptied(own);

    expect(await readdir(join(box.media, "Singles", "Video"))).toEqual(["first-clip.mp4"]);
    expect(archiveOf("Singles")).toEqual(["pager1Video/first-clip.mp4"]);
    expect(await exists(join(box.media, own))).toBe(false);
    const marks = await getAccountMarks("Singles");
    expect(marks.favorites).toEqual(["Video/first-clip.mp4"]);
    expect(marks.resume["Video/first-clip.mp4"]).toMatchObject({ position: 5 });
    expect((await getAlbum(album.id))?.posts).toEqual([{ account: "Singles", key: "Video/first-clip.mp4" }]);
    expect(await singlesInfo()).toEqual({ "Video/first-clip.mp4": { title: "first clip", site: "example.com" } });
    expect((await listAccounts()).map((account) => account.folder)).toEqual(["Singles"]);
    // What a phone shows on the tile.
    expect((await getOfflineIndexSnapshot()).accounts).toMatchObject([{ folder: "Singles", websites: { "Video/first-clip.mp4": "example.com" } }]);
  });

  it("keeps both of two files with one name", async () => {
    for (const [id, page] of [["r1", "one/clip"], ["r2", "two/clip2"]] as const) {
      const run = await downloaded(id, link(page), ["Video/clip.mp4"]);
      expect(await settleSingle(run)).toBe("Singles");
    }
    expect((await readdir(join(box.media, "Singles", "Video"))).sort()).toEqual(["clip.mp4", "clip_2.mp4"]);
    expect(archiveOf("Singles")).toHaveLength(2);
  });

  it("sends the same link to Singles the next time, where its archive knows it", async () => {
    const run = await downloaded("r1", link("first-clip"), ["Video/first-clip.mp4"]);
    const { mediaRoot } = await getSettings();
    expect(await resolveDownloadFolder(run.spec, mediaRoot, [])).toMatchObject({ ok: true, folder: "example.com_first-clip" });
    await settleSingle(run);
    expect(await resolveDownloadFolder(run.spec, mediaRoot, [])).toEqual({ ok: true, folder: "Singles" });
    expect(await resolveDownloadFolder({ site: "url", account: link("other") }, mediaRoot, [])).toMatchObject({ ok: true, folder: "example.com_other" });
  });
});

describe("what stays in its own folder", () => {
  it.each([
    ["two files", link("set"), ["Image/a.jpg", "Image/b.jpg"], {}],
    ["a folder the user named", link("set"), ["Image/a.jpg"], { folder: "holiday" }],
    ["the first post of an account", "https://x.com/alice/status/1800000000000000001", ["Video/1800000000000000001_1.mp4"], { folder: "alice" }],
    ["a post that hides its account", "https://www.instagram.com/p/AbC123/", ["Image/3400000000000000001.jpg"], { folder: "instagram_posts" }],
    ["an account", "alice", ["Image/1800000000000000001_1.jpg"], { site: "x" as const }],
  ])("%s", async (_what, account, files, over) => {
    const run = await downloaded("r1", account, files, over);
    expect(await settleSingle(run)).toBeNull();
    expect(await exists(join(box.media, "Singles"))).toBe(false);
    expect(await planTidy()).toEqual([]);
  });

  it("everything, while Singles is an account of the user's own", async () => {
    await downloaded("r0", "Singles", ["Image/1800000000000000001_1.jpg"], { site: "x" });
    const run = await downloaded("r1", link("first-clip"), ["Video/first-clip.mp4"]);
    expect(await settleSingle(run)).toBeNull();
    expect(await planTidy()).toEqual([]);
  });
});

describe("Singles in the library", () => {
  it("is never updated, renamed or taken by an account of that name", async () => {
    await settleSingle(await downloaded("r1", link("first-clip"), ["Video/first-clip.mp4"]));
    const settings = await getSettings();
    const from = (await settleFolderSources(settings.mediaRoot, ["Singles"], await listRuns(1000))).get("singles");
    expect(holdsSingles("Singles", from)).toBe(true);
    const [entry] = (await listAccounts()).filter((account) => account.folder === "Singles");
    expect(buildUpdateSpec("Singles", entry!, await listRuns(1000), settings, { from }).ok).toBe(false);
    expect(await updateAccountFolder("Singles")).toMatchObject({ ok: false, error: expect.stringContaining("nothing to update") });
    expect((await renameAccountFolder("Singles", "Other")).ok).toBe(false);
    expect((await detectFolderSites(settings.mediaRoot, "Singles", [])).mixed).toBe(false);
    expect(await resolveDownloadFolder({ site: "x", account: "singles" }, settings.mediaRoot, [])).toMatchObject({ ok: true, folder: "singles_x" });
  });
});

describe("Tidy up", () => {
  it("lists the folders with one file, and moves only those agreed to", async () => {
    await downloaded("r1", link("first-clip"), ["Video/first-clip.mp4"]);
    await downloaded("r2", link("second-clip"), ["Video/second-clip.mp4"]);
    await downloaded("r3", link("set"), ["Image/a.jpg", "Image/b.jpg"]);
    await downloaded("r4", "alice", ["Image/1800000000000000001_1.jpg"], { site: "x" });
    const plan = await planTidy();
    expect(plan.map((item) => [item.folder, item.title, item.site])).toEqual([
      ["example.com_first-clip", "first clip", "example.com"],
      ["example.com_second-clip", "second clip", "example.com"],
    ]);
    expect(await exists(join(box.media, "Singles"))).toBe(false);

    expect(await tidySingles(["example.com_first-clip", "alice"])).toEqual({ moved: 1, left: 1 });
    expect((await listAccounts()).map((account) => account.folder).sort()).toEqual(["Singles", "alice", "example.com_second-clip", "example.com_set"]);
    expect((await getRun("r1"))?.spec.folder).toBe("Singles");
  });
});

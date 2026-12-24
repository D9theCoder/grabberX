import { expect, it } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { postKeyOf } from "@grabberx/shared/lib/gallery";
import type { LibraryEntry, SiteId } from "@grabberx/shared/lib/spec";
import { buildUpdateSpec, enrichLibraryEntry, folderKey } from "@/lib/update-spec";
import { namedAlbums } from "@/server/album-names";
import { settleFolderSources } from "@/server/folder-site";
import { createAlbum, getAccountMarks, getAlbum, rememberSources, setFavorites } from "@/server/gallery-state";
import { claimForPhone } from "@/server/library-commands";
import { createOwnFolder } from "@/server/own-files";
import { accountOf, setFolderAccount } from "@/server/set-account";
import { getSettings, listRuns, saveRun, saveSettings } from "@/server/store";
import { fileSandbox, jobSpec, put, putArchive, runOf } from "@/test/kit";

const box = fileSandbox();
let made = 0;
/** A folder and an account of its own for each try. */
const newName = () => `set${(made += 1)}`;

/** An account's folder with files, and no word on whose they are. */
async function putAlbum(folder: string, ...names: string[]): Promise<void> {
  await putArchive(box.media, folder, []);
  for (const name of names) await put(box.media, `${folder}/Image/${name}`);
}

async function known(folder: string) {
  const runs = await listRuns(100_000);
  const from = (await settleFolderSources(box.media, [folder], runs, { save: false })).get(folderKey(folder));
  const entry = { folder, layout: "byType" } as LibraryEntry;
  return { from, entry: enrichLibraryEntry(entry, runs, [], from?.source), update: buildUpdateSpec(folder, entry, runs, await getSettings(), { from, archiveTip: { tweetId: "2120165612320411776", timelineId: "2120165612320411776", instagramId: "2120165612320411776" } }) };
}

const whole = ({ update }: Awaited<ReturnType<typeof known>>) => {
  if (!update.ok) throw new Error(update.error);
  const { abortAfterSkipped, sincePostId, sinceTime } = update.data.spec.advanced;
  return abortAfterSkipped === undefined && sincePostId === undefined && sinceTime === undefined;
};

/** What an album can be before the user says whose it is. */
const BEFORE = ["nothing known", "site only", "own files", "same account", "another account", "another site"] as const;
const ENDED = ["done", "failed", "paused itself"] as const;

holds("an album gets the account the user says, reads all of it once where it is a new one, and nothing of before holds it back", [
  fc.constantFrom(...BEFORE),
  fc.constantFrom(...ENDED),
  fc.constantFrom<SiteId>("x", "instagram"),
], async (before, ended, site) => {
  const folder = newName();
  const account = `acct_${folder}`;
  const old = before === "same account" ? account : `old_${folder}`;
  if (before === "own files") await createOwnFolder({ folder });
  else await putAlbum(folder, "2120165612320411776_1.jpg");
  const was: SiteId = before === "another site" ? (site === "x" ? "instagram" : "x") : site;
  if (before === "site only") await rememberSources([{ folder, source: { site } }]);
  if (["same account", "another account", "another site"].includes(before)) {
    const run = runOf(`2026-01-01T00-00-00_${folder}`, jobSpec({ site: was, account: old, folder }), ended === "done" ? { status: "done" } : { status: "failed", errorKind: "notFound" });
    await saveRun({ ...run, startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:01:00Z", ...(ended === "paused itself" ? { pausedAccount: true } : {}) });
    if (ended === "paused itself") await saveSettings({ pausedAccounts: [folder] });
    await settleFolderSources(box.media, [folder], await listRuns(100_000));
  }

  const isNew = before !== "same account";
  expect(await setFolderAccount({ folder, linked: { site, account: `@${account}` } })).toEqual({ ok: true, data: { folder, linked: { site, account }, readsAll: isNew } });
  const now = await known(folder);
  expect(now.from).toMatchObject({ source: { site, account }, guessed: false });
  expect(await accountOf(folder)).toEqual({ site, account });
  if (!now.update.ok) throw new Error(now.update.error);
  expect(now.update.data.spec).toMatchObject({ site, account, folder });
  if (isNew) {
    expect(whole(now)).toBe(true);
    expect([now.entry.health, now.entry.lastRunFailed ?? false]).toEqual([undefined, false]);
    expect((await getSettings()).pausedAccounts).not.toContain(folder);
  }
  // Saying it once more changes nothing.
  expect(await setFolderAccount({ folder, linked: { site, account } })).toMatchObject({ ok: true, data: { readsAll: false } });
  // A download the user starts later is the newer word.
  await saveRun({ ...runOf(`2099-01-01T00-00-00_${folder}`, jobSpec({ site, account: `later_${folder}`, folder }), { status: "done" }), startedAt: "2099-01-01T00:00:00Z", endedAt: "2099-01-01T00:01:00Z" });
  expect((await known(folder)).from?.source?.account).toBe(`later_${folder}`);
}, { runs: 40 });

holds("no account is set for two folders, and what is refused changes nothing", [fc.boolean(), fc.boolean()], async (link, upper) => {
  const [first, second] = [newName(), newName()];
  await putArchive(box.media, first, ["twitter2120165612320411776_0_1"]);
  await putArchive(box.media, second, ["twitter2120165612320411777_0_1"]);
  const account = upper ? first.toUpperCase() : first;
  await rememberSources([{ folder: first, source: { site: "x", account: first } }]);
  const before = await getAccountMarks(second);
  const refused = await setFolderAccount({ folder: second, linked: link ? { site: "url", account: `https://x.com/${account}` } : { site: "x", account } });
  expect(refused).toMatchObject({ ok: false, field: "account", error: expect.stringContaining(`"${first}"`) });
  expect(await getAccountMarks(second)).toEqual(before);
}, { runs: 8 });

it("keeps the number of an account that has another name, and drops it when the old name is another account's", async () => {
  const folder = newName();
  await putAlbum(folder, "2120165612320411776_1.jpg");
  await rememberSources([{ folder, source: { site: "x", account: "before", id: "12" } }]);
  expect(await setFolderAccount({ folder, linked: { site: "x", account: "after" } })).toMatchObject({ ok: true, data: { readsAll: false } });
  expect((await known(folder)).from?.source).toMatchObject({ account: "after", id: "12" });

  const failed = runOf(`2098-01-01T00-00-00_${folder}`, jobSpec({ site: "x", account: "after", folder, accountId: "12" }), { status: "failed", errorKind: "otherAccount" });
  await saveRun({ ...failed, startedAt: "2098-01-01T00:00:00Z", endedAt: "2098-01-01T00:01:00Z" });
  expect(await accountOf(folder)).toEqual({ site: "x", account: "after", reused: true });
  expect(await setFolderAccount({ folder, linked: { site: "x", account: "after" } })).toMatchObject({ ok: true, data: { readsAll: true } });
});

it("keeps favorites and albums when the site was another one than thought", async () => {
  const folder = newName();
  // Instagram's name for a file. Read as X's it is a file of its own.
  const names = ["3456789012345678901_3456789012345678902.jpg", "3456789012345678901_3456789012345678903.jpg"];
  await putAlbum(folder, ...names);
  await rememberSources([{ folder, source: { site: "tiktok" } }]);
  const keyIn = (site: SiteId, name: string) => postKeyOf({ name, path: `Image/${name}` }, site);
  const old = names.map((name) => keyIn("tiktok", name));
  await setFavorites(folder, old, true);
  const album = await createAlbum(folder, old.map((key) => ({ account: folder, key })));
  expect(await setFolderAccount({ folder, linked: { site: "instagram", account: `insta_${folder}` } })).toMatchObject({ ok: true });
  const wanted = [...new Set(names.map((name) => keyIn("instagram", name)))];
  expect([...(await getAccountMarks(folder)).favorites].sort()).toEqual(wanted.sort());
  expect((await getAlbum(album.id))?.posts.map(({ key }) => key).sort()).toEqual(wanted.sort());
});

it("waits for what is going on in the folder, and refuses Singles, a post's link and a folder that isn't there", async () => {
  const folder = newName();
  await putAlbum(folder, "2120165612320411776_1.jpg");
  const linked = { site: "x", account: "somebody" };
  const release = claimForPhone(folder);
  expect(await setFolderAccount({ folder, linked })).toMatchObject({ ok: false, error: expect.stringContaining("busy") });
  release?.();
  expect(await setFolderAccount({ folder: "nowhere", linked })).toMatchObject({ ok: false });
  expect(await setFolderAccount({ folder, linked: { site: "url", account: "https://www.instagram.com/p/ABC/" } })).toMatchObject({ ok: false, field: "account", error: expect.stringContaining("one post") });
  expect(await setFolderAccount({ folder, linked: { site: "nosuch", account: "a" } })).toMatchObject({ ok: false });
});

it("names albums by their account on every list, and an account really called so by all of it", async () => {
  const [name, real] = [newName(), `${newName()}_instagram`];
  for (const folder of [name, `${name}_instagram`, real]) await putAlbum(folder, "1_1.jpg");
  await setFolderAccount({ folder: `${name}_instagram`, linked: { site: "instagram", account: name } });
  await setFolderAccount({ folder: real, linked: { site: "instagram", account: real } });
  const albums = new Map((await namedAlbums()).map((album) => [album.folder, album]));
  expect(albums.get(`${name}_instagram`)).toEqual({ folder: `${name}_instagram`, site: "instagram", account: name });
  expect(albums.get(real)).toEqual({ folder: real, site: "instagram", account: real });
});

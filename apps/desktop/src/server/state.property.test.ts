import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { runStatus } from "@grabberx/shared/testing/arbitraries";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import type { Run, SiteId } from "@grabberx/shared/lib/spec";
import { smoothCacheSchema } from "@grabberx/shared/lib/smooth-cache";
import { folderSource, siteOfSource } from "@/lib/folder-source";
import { WINDOW_MS } from "@/lib/request-budget";
import { compareRunIds } from "@/lib/run-order";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import { fileSandbox, jobSpec, put, runOf } from "@/test/kit";

const box = fileSandbox();
type State = typeof import("@/server/gallery-state");
let state: State;
let store: typeof import("@/server/store");
beforeEach(async () => {
  state = await import("@/server/gallery-state");
  store = await import("@/server/store");
  // At its start the queue marks runs left active as interrupted, which must not be the ones made here.
  await (await import("@/server/run-queue")).runQueue.whenReady();
});
const fresh = async () => {
  (await import("@/server/caption-index")).closeCaptions();
  await rm(box.home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await mkdir(box.home, { recursive: true });
};

const NAMES = ["alice", "bob", "carol"] as const;
const name = fc.constantFrom(...NAMES);
const post = fc.constantFrom("111", "222", "333", "Image/a.jpg", "Video/b.mp4");
const action = fc.oneof(
  fc.record({ do: fc.constant("star" as const), account: name, post, on: fc.boolean() }),
  fc.record({ do: fc.constant("album" as const), account: name, post, on: fc.boolean() }),
  fc.record({ do: fc.constant("resume" as const), account: name, post }),
  fc.record({ do: fc.constant("open" as const), account: name }),
);
type Action = typeof action extends fc.Arbitrary<infer T> ? T : never;

async function play(actions: readonly Action[]): Promise<string> {
  await fresh();
  const album = (await state.createAlbum("Best")).id;
  for (const act of actions) {
    if (act.do === "star") await state.setFavorites(act.account, [act.post], act.on);
    else if (act.do === "album") await state.changeAlbumPosts(album, [{ account: act.account, key: act.post }], act.on).catch(() => {});
    else if (act.do === "resume") await state.saveResume(act.account, act.post, 50, 100);
    else await state.recordOpened(act.account, 1_000_000);
  }
  return album;
}

/** Everything kept of an account, without the order it came in. */
async function everything(album: string) {
  const accounts = Object.fromEntries(
    await Promise.all(
      NAMES.map(async (account) => {
        const { favorites, resume, views, openedAt } = await state.getAccountMarks(account);
        return [account, { favorites: [...favorites].sort(), resume, views, openedAt }] as const;
      }),
    ),
  );
  const posts = ((await state.getAlbum(album))?.posts ?? []).map(({ account, key }) => `${account.toLowerCase()} ${key}`);
  expect(new Set(posts).size).toBe(posts.length);
  return { accounts, posts: posts.sort() };
}

const title = fc.constantFrom("Cats", "cats", "  Best   of ", "Best of", "Dogs", "   ");
const some = fc.array(fc.record({ account: fc.constantFrom("alice", "Alice", "bob"), key: post }), { maxLength: 4 });
const which = fc.nat(5);
const albumStep = fc.oneof(
  { weight: 3, arbitrary: fc.record({ do: fc.constant("make" as const), title, posts: some }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("rename" as const), which, title }) },
  { weight: 4, arbitrary: fc.record({ do: fc.constant("put in" as const), which, posts: some }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("take out" as const), which, posts: some }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("delete" as const), which }) },
);

holds("an album holds each post once under a name of its own, keeps their order, and changes no favorite", [fc.array(albumStep, { minLength: 2, maxLength: 14 })], async (steps) => {
  await fresh();
  await state.setFavorites("alice", ["111"], true);
  const all: { id: string; name: string; posts: { account: string; key: string }[]; gone?: boolean }[] = [];
  const here = () => all.filter((album) => !album.gone);
  const clean = (text: string) => text.trim().replace(/\s+/g, " ");
  const same = (a: { account: string; key: string }, b: { account: string; key: string }) => a.account.toLowerCase() === b.account.toLowerCase() && a.key === b.key;
  const added = (posts: (typeof all)[number]["posts"], more: typeof posts) => more.reduce((sum, one) => (sum.some((other) => same(other, one)) ? sum : [...sum, one]), posts);
  for (const step of steps) {
    const album = "which" in step ? all[step.which % Math.max(1, all.length)] : undefined;
    const name = "title" in step ? clean(step.title) : "";
    const free = name !== "" && !here().some((other) => other !== album && other.name.toLowerCase() === name.toLowerCase());
    if (step.do === "make") {
      const made = state.createAlbum(step.title, step.posts);
      if (free) all.push({ id: (await made).id, name, posts: added([], step.posts) });
      else await expect(made).rejects.toBeInstanceOf(state.AlbumError);
    } else if (!album) continue;
    else if (step.do === "delete") {
      await state.deleteAlbum(album.id);
      album.gone = true;
    } else if (step.do === "rename") {
      const renamed = state.renameAlbum(album.id, step.title);
      if (free && !album.gone) {
        await renamed;
        album.name = name;
      } else await expect(renamed).rejects.toBeInstanceOf(state.AlbumError);
    } else {
      const change = state.changeAlbumPosts(album.id, step.posts, step.do === "put in");
      if (album.gone) {
        await expect(change).rejects.toThrow("doesn't exist");
        continue;
      }
      const posts = step.do === "put in" ? added(album.posts, step.posts) : album.posts.filter((one) => !step.posts.some((other) => same(one, other)));
      expect(await change).toBe(Math.abs(posts.length - album.posts.length));
      album.posts = posts;
    }
    const kept = here().map(({ id, name, posts }) => ({ id, name, posts }));
    expect((await state.listAlbums()).map(({ id, name, posts }) => ({ id, name, posts }))).toEqual(kept);
    expect(JSON.parse(await readFile(join(box.home, "gallery.json"), "utf8")).albums ?? []).toMatchObject(kept);
  }
  expect((await state.getAccountMarks("alice")).favorites).toEqual(["111"]);
}, { runs: 40 });

const actions = fc.array(action, { maxLength: 10 });

describe("what is kept of an account", () => {
  holds("goes along when its folder is renamed, and nobody else's changes", [actions, name], async (acts, from) => {
    const album = await play(acts);
    const before = await everything(album);
    await state.renameAccountState(from, "dave");
    const after = await state.getAccountMarks("dave");
    expect([...after.favorites].sort()).toEqual(before.accounts[from]!.favorites);
    expect(after.resume).toEqual(before.accounts[from]!.resume);
    expect(after.views).toEqual(before.accounts[from]!.views);
    await state.renameAccountState("dave", from);
    expect(await everything(album)).toEqual(before);
  }, { runs: 25 });

  holds("comes back as it was when a deleted folder does", [actions, name], async (acts, account) => {
    const album = await play(acts);
    const before = await everything(album);
    const taken = await state.takeAccountState(account);
    const without = await everything(album);
    expect(without.accounts[account]!.favorites).toEqual([]);
    expect(without.posts.some((key) => key.startsWith(`${account} `))).toBe(false);
    await state.returnAccountState(account, taken);
    expect(await everything(album)).toEqual(before);
  }, { runs: 25 });

  holds("comes back as it was when a deleted file does", [actions, name, fc.constantFrom("Image/a.jpg", "Video/b.mp4")], async (acts, account, path) => {
    const album = await play(acts);
    const before = await everything(album);
    await state.forgetFile(account, path);
    const without = await everything(album);
    expect(without.accounts[account]!.favorites).not.toContain(path);
    await state.rememberFile(account, path);
    expect(await everything(album)).toEqual(before);
  }, { runs: 25 });

  holds("is added to by an import, never replaced, and a second import adds nothing", [actions, actions], async (theirs, ours) => {
    await play(theirs);
    const text = await state.exportMarks();
    const album = await play(ours);
    const before = await everything(album);
    await state.importMarks(text);
    const once = await everything(album);
    for (const account of NAMES) {
      expect(once.accounts[account]!.favorites).toEqual(expect.arrayContaining(before.accounts[account]!.favorites));
      expect(once.accounts[account]!.resume).toMatchObject(before.accounts[account]!.resume);
    }
    expect(once.posts).toEqual(expect.arrayContaining(before.posts));
    expect(await state.importMarks(text)).toMatchObject({ favorites: 0, albums: 0, posts: 0 });
    expect(await everything(album)).toEqual(once);
  }, { runs: 20 });

  holds("says after an import whose folder it is, and keeps what is known here already", [fc.boolean(), fc.boolean()], async (linked, known) => {
    const source = { site: "instagram" as const, account: "someone" };
    await state.takeAccountState("alice");
    await state.startOwnAccount("alice", linked ? source : undefined);
    const text = await state.exportMarks();
    await state.takeAccountState("alice");
    const here = { site: "reddit" as const, account: "alice" };
    if (known) await state.rememberSources([{ folder: "alice", source: here }]);
    await state.importMarks(text);
    const { own, source: told } = await state.peekAccountMarks("alice");
    expect({ own, told }).toEqual(known ? { own: undefined, told: here } : { own: true, told: linked ? source : undefined });
    await state.takeAccountState("alice");
  });

  holds("is all there however many changes come at once", [fc.array(fc.record({ do: fc.constantFrom("star" as const, "album" as const), account: name, post, on: fc.constant(true) }), { minLength: 2, maxLength: 12 })], async (acts) => {
    const album = await play([]);
    await Promise.all(acts.map((act) => (act.do === "star" ? state.setFavorites(act.account, [act.post], true) : state.changeAlbumPosts(album, [{ account: act.account, key: act.post }], true))));
    const { accounts, posts } = await everything(album);
    for (const act of acts) expect(act.do === "star" ? accounts[act.account]!.favorites : posts).toContain(act.do === "star" ? act.post : `${act.account} ${act.post}`);
  }, { runs: 20 });
});

describe("whose folder it is", () => {
  const site = fc.constantFrom<Exclude<SiteId, "url">>("x", "instagram", "bluesky", "reddit");
  const evidence = fc.record({
    site,
    later: fc.array(site, { maxLength: 4 }),
    archived: fc.subarray<SiteId>(["x", "instagram", "bluesky", "reddit"]),
    pruned: fc.nat(5),
  });
  const run = (of: SiteId, at: number, saved = 5): Run =>
    runOf(`2026-01-0${at + 1}T00-00-00_alice`, jobSpec({ site: of, account: of === "bluesky" ? "alice.bsky.social" : "alice", folder: "alice" }), { counts: { saved, skipped: 1, failed: 0 } });

  // An Instagram account turned into the X account of its name when its runs had left the history.
  holds("stays settled, whatever runs come later or leave the history", [evidence], ({ site: own, later, archived, pruned }) => {
    const archive = { sites: [...new Set<SiteId>([own, ...archived])], other: false };
    const first = folderSource({ folder: "alice", runs: [run(own, 0)], archive: { sites: [own], other: false } });
    expect(siteOfSource(first.source!)).toBe(own);
    const history = [run(own, 0), ...later.map((of, at) => run(of, at + 1))].reverse().slice(0, Math.max(0, later.length + 1 - pruned));
    const after = folderSource({ folder: "alice", runs: history, archive, remembered: first.source });
    expect(after.source).toEqual(first.source);
    expect(after.sites[0]).toBe(own);
  }, { runs: 300 });
  holds("is never made up where nothing says it", [fc.stringMatching(/^[a-z0-9_]{1,15}$/)], (folder) => {
    expect(folderSource({ folder, runs: [], archive: { sites: [], other: false } })).toEqual({ sites: [], guessed: false });
  });
});

describe("the history on the disk", () => {
  holds("tidying it keeps every run that isn't over, and the newest of those that are", [fc.array(runStatus, { minLength: 1, maxLength: 12 }), fc.integer({ min: 1, max: 8 })], async (statuses, keep) => {
    await fresh();
    const runs = statuses.map((status, at) => runOf(`2026-01-01T00-00-00_acct${at === 0 ? "" : `-${at + 1}`}`, jobSpec(), { status }));
    await Promise.all(runs.map((each) => store.saveRun(each)));
    await store.pruneRuns(keep);
    const newest = [...runs].sort((a, b) => compareRunIds(a.id, b.id));
    const left = (await store.listRuns(1000)).map(({ id }) => id);
    const over = newest.filter(({ status }) => !isActiveStatus(status));
    expect(left).toEqual(newest.filter((run) => !over.slice(keep).includes(run)).map(({ id }) => id));
  }, { runs: 25 });
});

describe("settings", () => {
  // The limit set in Storage was lost when another cache setting changed on the Motion page.
  holds("one that changes leaves the others, also when several change at once", [fc.shuffledSubarray([{ limitGB: 7 }, { days: 3 }, { keepSpeeds: true }] as const, { minLength: 1 })], async (changes) => {
    await fresh();
    const { getCacheSettings, saveCacheSettings } = await import("@/server/smooth/cache");
    const before = await getCacheSettings();
    await Promise.all(changes.map((change) => saveCacheSettings(change)));
    expect(await getCacheSettings()).toEqual(smoothCacheSchema.parse(Object.assign({}, before, ...changes)));
  }, { runs: 12 });

  holds("all that is kept of an account follows its folder to a new name, with Drive on or off", [fc.record({ syncs: fc.subarray([...NAMES]), stays: fc.subarray([...NAMES]), onDrive: fc.subarray([...NAMES]), paused: fc.subarray([...NAMES]), starred: fc.subarray([...NAMES]), seen: fc.subarray([...NAMES]), own: fc.subarray([...NAMES]), checked: fc.subarray([...NAMES]), captions: fc.subarray([...NAMES]), smoothed: fc.subarray([...NAMES]), ghost: fc.boolean() }), name, fc.boolean()], async (has, from, enabled) => {
    await fresh();
    await rm(box.media, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(box.media);
    const settings = await import("@/server/drive/settings");
    const catalog = await import("@/server/drive/catalog");
    const { moveAccountFolder } = await import("@/server/library");
    settings.resetDriveSettingsCache();
    await settings.saveDriveSettings({ accounts: has.syncs, keepOnPc: has.stays, enabled });
    await catalog.retainDriveAccounts([]);
    for (const account of NAMES) await catalog.clearPendingDriveRename(account);
    await store.saveSettings({ mediaRoot: box.media, pausedAccounts: has.paused });
    for (const account of NAMES) {
      await put(box.media, `${account}/Image/1.jpg`);
      await store.saveRun(runOf(`2026-01-01T00-00-00_${account}`, jobSpec({ account, folder: account })));
    }
    for (const account of has.onDrive) await catalog.recordDriveUploadedFile({ account, path: "Image/1.jpg", fileId: account, size: 1, modifiedTime: "2026-01-01T00:00:00Z" } as never);
    const { checkStore, waitingOf } = await import("@/server/update-check-store");
    // Each with a number of its own, and maybe one left by an earlier folder that had the new name.
    const found = [...has.checked, ...(has.ghost ? ["dave"] : [])].map((folder) => ({ folder, state: "stale" as const, newFiles: folder === "dave" ? 99 : NAMES.indexOf(folder as (typeof NAMES)[number]) + 1, more: false }));
    checkStore.state = { status: "done", total: found.length, checked: found.length, cancelled: false, results: found };
    checkStore.waiting.clear();
    for (const { folder, newFiles, more } of found) checkStore.waiting.set(folder, { newFiles, more });
    // Saved for the next start, beside whose folders are the user's own.
    const { changeCheckHistory, readCheckHistory } = await import("@/server/check-history");
    await changeCheckHistory((history) => {
      history.last = { at: 1, total: found.length, checked: found.length, cancelled: false, results: found };
    });
    for (const account of has.own) await state.startOwnAccount(account, undefined);
    for (const account of has.starred) await state.setFavorites(account, ["111"], true);
    const later = Date.now() + 1000;
    await state.markPostsSeen(has.seen.map((account) => ({ account, keys: ["222"], at: later })));
    const { markWhole, wholeAccounts, toldOf, takeCaptionNotes, captionNotesDir } = await import("@/server/caption-index");
    for (const account of [...NAMES, "dave"]) await markWhole(account, false);
    for (const account of has.captions) {
      await put(captionNotesDir(), "all.jsonl", `${JSON.stringify({ gx_path: join(box.media, account, "Image", "1.jpg"), category: "page", title: `words of ${account}` })}\n`);
      await takeCaptionNotes(box.media, { name: "all" });
      await markWhole(account, true);
    }
    const { listCopies, partPath, publishCopy } = await import("@/server/smooth/cache");
    for (const account of has.smoothed) {
      const base = Buffer.from(account).toString("hex").padStart(40, "0");
      const part = await partPath(account);
      await writeFile(part, "copy");
      await publishCopy(part, `${base}-60000`, { account, path: "Image/1.jpg", version: "1", base, fps: 60, madeWith: "", createdAt: 1, watchedAt: Date.now() });
    }
    await moveAccountFolder(from, "dave");
    expect((await listCopies()).map(({ account }) => account).sort()).toEqual(has.smoothed.map((account) => (account === from ? "dave" : account)).sort());
    expect([...(await wholeAccounts())].sort()).toEqual(has.captions.map((account) => (account === from ? "dave" : account)).sort());
    for (const account of has.captions) expect((await toldOf(account === from ? "dave" : account, "Image/1.jpg"))?.caption).toBe(`words of ${account}`);
    expect((await readCheckHistory()).last?.results).toEqual(found.filter(({ folder }) => folder !== "dave").map((result) => (result.folder === from ? { ...result, folder: "dave" } : result)));
    const own: string[] = [];
    for (const account of [...NAMES, "dave"]) if ((await state.getAccountMarks(account)).own) own.push(account);
    expect(own.sort()).toEqual(has.own.map((account) => (account === from ? "dave" : account)).sort());
    const results = checkStore.state.status === "done" ? checkStore.state.results : [];
    const kept = found.filter(({ folder }) => folder !== "dave").map((result) => (result.folder === from ? { ...result, folder: "dave" } : result));
    expect(results).toEqual(kept);
    expect(checkStore.waiting.size).toBe(kept.length);
    for (const { folder, newFiles } of kept) expect(waitingOf(folder)?.newFiles).toBe(newFiles);
    const renamed = (names: readonly string[]) => names.map((each) => (each === from ? "dave" : each)).sort();
    const lists = await settings.getDriveSettings();
    const starred: string[] = [];
    const seen: string[] = [];
    for (const account of [...NAMES, "dave"]) if ((await state.getAccountMarks(account)).seenPosts?.["222"] === later) seen.push(account);
    expect(seen.sort()).toEqual(renamed(has.seen));
    for (const account of [...NAMES, "dave"]) if ((await state.getAccountMarks(account)).favorites.length > 0) starred.push(account);
    expect({
      syncs: [...lists.accounts].sort(),
      stays: [...lists.keepOnPc].sort(),
      onDrive: (await catalog.listDriveAccounts()).map(({ account }) => account).sort(),
      renamesToDo: (await catalog.getPendingDriveRenames()).length,
      paused: [...(await store.getSettings()).pausedAccounts].sort(),
      starred: starred.sort(),
      runs: (await store.listRuns()).map(({ spec }) => folderNameFor(spec)).sort(),
    }).toEqual({
      syncs: renamed(has.syncs),
      stays: renamed(has.stays),
      onDrive: renamed(has.onDrive),
      renamesToDo: has.syncs.includes(from) || has.onDrive.includes(from) ? 1 : 0,
      paused: renamed(has.paused),
      starred: renamed(has.starred),
      runs: renamed(NAMES),
    });
  }, { runs: 16 });

  holds("a pause made while another is written is kept", [fc.uniqueArray(name, { minLength: 1 }), fc.uniqueArray(name)], async (pause, resume) => {
    await fresh();
    await Promise.all(NAMES.filter((each) => resume.includes(each)).map((each) => store.setAccountPaused(each, true)));
    await Promise.all([...pause.map((each) => store.setAccountPaused(each, true)), ...resume.filter((each) => !pause.includes(each)).map((each) => store.setAccountPaused(each, false))]);
    expect([...(await store.getSettings()).pausedAccounts].sort()).toEqual([...pause].sort());
  }, { runs: 12 });
});

describe("the wait a site asked for", () => {
  const DAY = 86_400_000;
  // Cut to a day at every look, a wait noted while the clock was ahead started again each time and never ended.
  holds("ends within a day and a window, however often it is looked at, also after a restart", [fc.integer({ min: -3 * DAY, max: 300 * DAY }), fc.integer({ min: 1, max: 7200 }), fc.array(fc.record({ later: fc.integer({ min: 1, max: DAY / 4 }), restart: fc.boolean() }), { minLength: 1, maxLength: 12 })], async (ahead, seconds, looks) => {
    await fresh();
    const { RequestBudget } = await import("@/server/request-budget");
    const start = Date.UTC(2026, 5, 1);
    let now = start + ahead;
    const open = () => new RequestBudget(() => now, () => 0);
    let budget = open();
    await budget.limited("x", seconds);
    now = start;
    for (const { later, restart } of looks) {
      const until = await budget.heldUntil("x");
      if (ahead === 0) expect(until).toBe(now < start + seconds * 1000 ? start + seconds * 1000 : null);
      expect(until ?? now).toBeLessThanOrEqual(now + DAY + WINDOW_MS);
      await budget.flush();
      now += later;
      if (restart) budget = open();
    }
    now = Math.max(now, start + DAY + WINDOW_MS);
    const until = await budget.heldUntil("x");
    await budget.flush();
    expect(until).toBe(null);
  }, { runs: 40 });
});

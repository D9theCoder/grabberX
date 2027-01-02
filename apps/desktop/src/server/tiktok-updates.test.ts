import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseLine } from "@grabberx/shared/lib/parse-line";
import { phoneSteps } from "@grabberx/shared/lib/phone-downloads";
import type { JobSpec, LibraryEntry, Run } from "@grabberx/shared/lib/spec";
import { buildUpdateSpec } from "@/lib/update-spec";
import { readAllArchiveEntries, readArchiveTip } from "@/server/archive";
import { RequestBudget } from "@/server/request-budget";
import type { RunQueue } from "@/server/run-queue";
import type { StartProcess } from "@/server/runner";
import { UpdateChecker } from "@/server/update-check";
import { checkStore } from "@/server/update-check-store";
import { fileSandbox, jobSpec, listen, makeSandbox, settingsOf } from "@/test/kit";
import type { Sandbox } from "@/test/kit";

const root = resolve(__dirname, "../../../..");
const extractors = join(root, "scripts", "extractors");
const fake = join(root, "apps", "desktop", "src", "test", "extractors");
const exe = [process.env.GATHER_GALLERY_DL, join(root, "build", "gallery-dl", "gallery-dl.exe")].find((path) => path && existsSync(path));

const NOW = Math.floor(Date.now() / 1000);
const HOUR = 3600;
const PAGE = 15;

interface Post {
  id: string;
  /** When it came out, in Unix seconds. The site's list goes by this. */
  at: number;
  photos?: number;
  /** Its page can't be read, or says this code; or its file can't be had. */
  trouble?: "page" | "file" | number;
}

/** The nth newest post, one an hour. `uploaded` hours before it came out, which is what a post's number goes by. */
const postAt = (hoursAgo: number, more: Partial<Post> & { uploaded?: number } = {}): Post => {
  const { uploaded = 0, ...rest } = more;
  const at = NOW - hoursAgo * HOUR;
  return { id: ((BigInt(at - uploaded * HOUR) << BigInt(32)) + BigInt(7)).toString(), at, ...rest };
};

const page = (data: object) =>
  `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({ __DEFAULT_SCOPE__: data })}</script>`;

fileSandbox();
let queueModule: typeof import("@/server/run-queue");
let startProcess: StartProcess;
let site: Awaited<ReturnType<typeof listen>>;
let origin = "";
let box: Sandbox;
let posts: Post[] = [];
/** The list gives nothing from this page on. */
let listEnds = Infinity;
/** The list says no in proper JSON: from this page on, or to the first who asks for it. Or it tells that one there is nothing. */
let refused: number | "first" | "empty" | undefined;
let visitor: string | null = null;
/** From this page on TikTok says that there is nothing more, without any error: with these words, or on a page with posts. */
let noMore: { from: number; words?: object } | undefined;
/** The number of posts the profile speaks of, where it isn't that of the list. */
let counted: number | null | undefined;
/** A post that stays on top of the list. */
let pinned: Post | undefined;
/** So many tries at pages that don't open, and they do. */
let healsAfter = Infinity;
const asked = { lists: 0, posts: [] as string[] };
const budgets: RequestBudget[] = [];

const author = { id: "6800000000000000001", uniqueId: "alice", secUid: `MS4wLjABAAAA${"a".repeat(40)}` };

beforeAll(async () => {
  queueModule = await import("@/server/run-queue");
  ({ startProcess } = await import("@/server/runner"));
  site = await listen((request, response) => {
    const url = new URL(request.url!, origin);
    const html = (data: object) => response.writeHead(200, { "content-type": "text/html" }).end(page(data));
    const itemOf = (post: Post) => ({
      id: post.id, createTime: String(post.at), desc: `Post ${post.id}`, author,
      ...(post.photos
        ? { imagePost: { images: Array.from({ length: post.photos }, (_, n) => ({ imageURL: { urlList: [`${origin}/file/${post.id}/photo${n}.jpg`] }, imageWidth: 9, imageHeight: 9 })) } }
        : { video: { playAddr: `${origin}/file/${post.id}/clip.mp4`, format: "mp4" } }),
    });
    if (url.pathname === "/@alice") {
      html({ "webapp.user-detail": { userInfo: { user: { ...author, avatarLarger: `${origin}/file/me/face.jpg` }, ...(counted === null ? {} : { stats: { videoCount: counted ?? posts.length } }) } }, "webapp.app-context": {} });
    } else if (url.pathname === "/api/creator/item_list/") {
      asked.lists += 1;
      if (asked.lists >= listEnds) return void response.writeHead(200).end("");
      const over = noMore !== undefined && asked.lists >= noMore.from;
      if (over && noMore!.words) return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ statusCode: 0, ...noMore!.words }));
      const process = url.searchParams.get("process");
      visitor ??= process;
      if (refused === "empty" && process === visitor) return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ statusCode: 0, hasMorePrevious: false }));
      if (refused === "first" ? process === visitor : typeof refused === "number" && asked.lists >= refused) return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ statusCode: 10201, statusMsg: "" }));
      const before = Number(url.searchParams.get("cursor"));
      const left = posts.filter((post) => post.at * 1000 < before).sort((a, b) => b.at - a.at);
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ statusCode: 0, itemList: [...(pinned && asked.lists === 1 ? [pinned] : []), ...left.slice(0, PAGE).filter((post) => post !== pinned)].map(itemOf), hasMorePrevious: left.length > PAGE && !over }));
    } else if (url.pathname.startsWith("/@alice/video/")) {
      const post = posts.find(({ id }) => id === url.pathname.split("/").at(-1));
      if (!post) return void response.writeHead(404).end();
      asked.posts.push(post.id);
      if (post.trouble === "page" && healsAfter-- > 0) response.writeHead(200).end("<p>Try again</p>");
      else html({ "webapp.video-detail": typeof post.trouble === "number" ? { statusCode: post.trouble } : { itemInfo: { itemStruct: itemOf(post) } } });
    } else {
      const post = posts.find(({ id }) => url.pathname.includes(id));
      const trouble = post?.trouble === "file" && (!post.photos || url.pathname.endsWith(`photo${post.photos - 1}.jpg`));
      const film = url.pathname.endsWith("mp4");
      const file = Buffer.concat([Buffer.from(film ? "0000001866747970" : "ffd8ffe0", "hex"), Buffer.alloc(64, url.pathname)]);
      // Without its size gallery-dl takes a small file for none.
      response.writeHead(trouble ? 403 : 200, { "content-type": film ? "video/mp4" : "image/jpeg", "content-length": file.length }).end(file);
    }
  });
  origin = `http://127.0.0.1:${site.port}`;
  process.env.GRABBERX_TEST_SITE = origin;
});
afterAll(async () => {
  delete process.env.GRABBERX_TEST_SITE;
  await site.close();
});
beforeEach(async () => {
  box = await makeSandbox();
  posts = [];
  listEnds = Infinity;
  refused = undefined;
  noMore = undefined;
  counted = undefined;
  pinned = undefined;
  healsAfter = Infinity;
  forget();
  checkStore.state = { status: "idle" };
});
afterEach(async () => {
  await Promise.all(budgets.splice(0).map((budget) => budget.flush()));
  await box.remove();
});

function forget() {
  asked.lists = 0;
  asked.posts = [];
  visitor = null;
}

const start: StartProcess = (options) => startProcess({ ...options, argv: ["-X", fake, ...options.argv] });
const settings = () => settingsOf({ mediaRoot: box.media, galleryDlPath: exe!, cookies: { browser: "none" } });
const whole = (advanced: Partial<JobSpec["advanced"]> = {}) => jobSpec({ site: "tiktok", account: "alice" }, { cookies: { browser: "none" }, retries: 1, ...advanced });
const archive = () => join(box.media, "alice", "archive.sqlite3");
const entries = () => (existsSync(archive()) ? readAllArchiveEntries(archive()) : []);
const has = (post: Post) => entries().some((entry) => entry.startsWith(`tiktok${post.id}_`));
const missing = () => posts.filter((post) => !has(post)).length;

/** The PC: its queue, and its updates as Update builds them from what its runs did. */
function pcWith({ own = true } = {}) {
  const runs: Run[] = [];
  const queue: RunQueue = new queueModule.RunQueue({
    getSettings: async () => settings(),
    startProcess: start,
    probeTotal: async () => undefined,
    pageReader: async () => (own ? ({ extractors }) : null),
    staggerMs: 0,
  });
  const download = async (spec: JobSpec) => {
    forget();
    const { id } = await queue.enqueue(spec);
    const run = (await queue.waitFor(id))!;
    runs.unshift(run);
    return run;
  };
  const planned = async (more: Partial<JobSpec["advanced"]> = {}) => {
    const plan = buildUpdateSpec("alice", { folder: "alice", layout: "byType" }, runs, settings(), { archiveTip: await readArchiveTip(box.media, "alice") });
    if (!plan.ok) throw new Error(plan.error);
    return { ...plan.data.spec, advanced: { ...plan.data.spec.advanced, retries: 1, ...more } };
  };
  return { runs, download, update: async (more?: Partial<JobSpec["advanced"]>) => download(await planned(more)) };
}

/** "Check for updates". */
function checkOf(runs: Run[]): UpdateChecker {
  forget();
  const budget = new RequestBudget(Date.now, () => 0);
  budgets.push(budget);
  return new UpdateChecker({
    startProcess: start, budget,
    listAccounts: async () => [{ folder: "alice", layout: "byType" } as LibraryEntry],
    listRuns: async () => runs,
    getSettings: async () => settings(),
    isActive: () => false,
    pauseAccount: async () => {},
    pageReader: async () => ({ extractors }),
  });
}

/** The phone's own arguments, with its reader named on the command line, where the phone has it built in. */
async function onPhone(spec: JobSpec, said: string[] = []): Promise<number | null> {
  forget();
  let code: number | null = 0;
  for (const argv of phoneSteps(spec, { root: box.media, archives: join(box.media, "alice"), parts: join(box.media, "parts") })) {
    argv[argv.indexOf("--download-archive") + 1] = archive();
    code = (await start({ exe: exe!, argv: ["-X", extractors, ...argv], cwd: box.media, onEvent: () => {}, onRaw: (_, line) => said.push(line) }).done).exitCode || code;
  }
  return code;
}

describe.skipIf(!exe)("an update of a TikTok account, in the real gallery-dl", { timeout: 120_000 }, () => {
  const many = (count: number) => Array.from({ length: count }, (_, n) => postAt(n + 10));

  it("asks for one page of the list when little is new, on the PC, in a check and on the phone, where gallery-dl asks for all", async () => {
    posts = many(100);
    const pc = pcWith();
    expect(await pc.download(whole())).toMatchObject({ status: "done", counts: { saved: 101, failed: 0 } });
    expect([asked.lists, asked.posts.length, missing()]).toEqual([7, 100, 0]);

    expect(await pc.update()).toMatchObject({ status: "done", counts: { saved: 0 } });
    expect([asked.lists, asked.posts.length]).toEqual([1, 0]);

    posts.push(postAt(3), postAt(2));
    const checker = checkOf(pc.runs);
    checker.start();
    await checker.idle();
    expect(checker.snapshot()).toMatchObject({ results: [{ folder: "alice", state: "stale", newFiles: 2 }] });
    expect([asked.lists, asked.posts.length, missing()]).toEqual([1, 2, 2]);

    const since = (await readArchiveTip(box.media, "alice"))!.tiktokId!;
    expect(await onPhone(whole({ sincePostId: since, abortAfterSkipped: 20 }))).toBe(0);
    expect([asked.lists, asked.posts.length, missing()]).toEqual([1, 2, 0]);

    posts.push(postAt(1));
    const plain = await pcWith({ own: false }).download(whole({ sincePostId: since }));
    expect(plain).toMatchObject({ status: "done" });
    expect(asked.lists).toBe(7);
    expect(missing()).toBe(0);
  });

  it("asks for one page in each check while an end is in doubt, also when a look at it is due, and leaves that to the update", async () => {
    for (const parallel of [undefined, 3]) {
      posts = many(60);
      counted = 65;
      noMore = { from: parallel ? 1 : 3 };
      const pc = pcWith();
      expect(await pc.download(whole({ parallel }))).toMatchObject({ status: "done", newestPostId: "0" });
      noMore = undefined;
      hoursPass(21);
      posts.push(postAt(2));
      const noted = ends();
      for (let check = 0; check < 3; check += 1) {
        const checker = checkOf(pc.runs);
        checker.start();
        await checker.idle();
        expect(checker.snapshot()).toMatchObject({ results: [{ folder: "alice", state: "stale", newFiles: 1 }] });
        expect(asked.lists).toBe(1);
        checkStore.state = { status: "idle" };
      }
      expect(ends()).toEqual(noted);
      expect(await pc.update({ parallel })).toMatchObject({ status: "done" });
      expect(missing()).toBe(0);
      await box.remove();
      box = await makeSandbox();
    }
  });

  it("lists no further than it has to for the newest files and for Stop when caught up", async () => {
    posts = many(60);
    const pc = pcWith();
    await pc.download({ ...whole({ range: 10, parallel: 4 }), media: "videos" });
    expect([asked.lists, posts.filter(has).length]).toEqual([1, 10]);
    await pc.download(whole());
    expect(missing()).toBe(0);
    await pc.download({ ...whole({ abortAfterSkipped: 20 }), media: "videos" });
    expect(asked.lists).toBe(2);
  });

  it("gets what came out since, also over several pages, planned ahead, or beside a post that stays on top", async () => {
    posts = many(20);
    const pc = pcWith();
    await pc.download(whole());
    posts.push(...Array.from({ length: 40 }, (_, n) => postAt(9 - n / 10)), postAt(1, { uploaded: 200 }), postAt(0.5, { photos: 3 }));
    await pc.update();
    expect([asked.lists, missing()]).toEqual([3, 0]);
    expect(await readdir(join(box.media, "alice", "Image"))).toHaveLength(4);
  });

  it("asks for one page also where the account posts what isn't taken", async () => {
    posts = [...many(50), postAt(80, { photos: 2 })];
    const pc = pcWith();
    const photos = { ...whole(), media: "images" as const };
    expect(await pc.download(photos)).toMatchObject({ status: "done", counts: { saved: 3 }, newestPostId: posts[0]!.id });
    await pc.update();
    expect([asked.lists, asked.posts.length]).toEqual([1, 0]);
    posts.push(postAt(1, { photos: 1 }));
    expect(await pc.update()).toMatchObject({ status: "done", counts: { saved: 1 }, newestPostId: posts.at(-1)!.id });
    expect([asked.lists, asked.posts.length]).toEqual([1, 1]);
  });

  it("tries a post again that couldn't be read, although newer ones are here, and leaves it alone after a while", async () => {
    posts = many(40);
    const [broken, gone] = [posts[5]!, posts[25]!];
    broken.trouble = "page";
    gone.trouble = 10204;
    const pc = pcWith();
    expect(await pc.download(whole())).toMatchObject({ status: "done", counts: { failed: 2 } });
    expect(missing()).toBe(2);

    posts.push(postAt(3));
    delete broken.trouble;
    expect(await pc.update()).toMatchObject({ status: "done", counts: { saved: 1 + 1, failed: 1 } });
    expect([asked.lists, missing()]).toEqual([1, 1]);
    expect(asked.posts).toContain(gone.id);

    // By the next two updates, and then not before a day has gone by.
    await pc.update();
    expect(asked.posts).toEqual([gone.id]);
    await pc.update();
    expect(asked.posts).toEqual([]);
    const db = new DatabaseSync(archive());
    db.exec(`UPDATE archive SET entry = substr(entry, 1, instr(entry, 's_')) || '_3_${NOW - 25 * HOUR}_0' WHERE entry LIKE 'tiktokmissed_%'`);
    db.close();
    delete gone.trouble;
    expect(await pc.update()).toMatchObject({ status: "done", counts: { saved: 1, failed: 0 } });
    expect(asked.posts).toEqual([gone.id]);
    expect(missing()).toBe(0);
    expect(entries().filter((entry) => entry.startsWith("tiktokmissed"))).toEqual([]);
  });

  it("gets a video later whose file failed while newer ones were saved, on the PC and the phone", async () => {
    for (const phone of [false, true]) {
      posts = many(20);
      const pc = pcWith();
      await pc.download(whole());
      const failing = postAt(5, { trouble: "file" });
      posts.push(failing, postAt(4), postAt(3));
      const since = (await readArchiveTip(box.media, "alice"))!.tiktokId!;
      if (phone) expect(await onPhone(whole({ sincePostId: since }))).toBe(4);
      else expect(await pc.update()).toMatchObject({ status: "failed" });
      expect(missing()).toBe(1);
      delete failing.trouble;
      const newest = (await readArchiveTip(box.media, "alice"))!.tiktokId!;
      expect(BigInt(newest) > BigInt(failing.id)).toBe(true);
      if (phone) expect(await onPhone(whole({ sincePostId: newest }))).toBe(0);
      else expect(await pc.update()).toMatchObject({ status: "done" });
      expect(missing()).toBe(0);
      await box.remove();
      box = await makeSandbox();
    }
  });

  it("fails when the list breaks off, so that the next one reads on below what was saved", async () => {
    posts = many(60);
    listEnds = 3;
    const pc = pcWith();
    expect(await pc.download(whole())).toMatchObject({ status: "failed", counts: { saved: 31 } });
    expect(missing()).toBe(30);
    listEnds = Infinity;
    expect(await pc.update()).toMatchObject({ status: "done" });
    expect(missing()).toBe(0);
    await pc.update();
    expect(asked.lists).toBe(1);
  });

  it("fails when a page of the list is refused in proper words, for one of several downloads at once too", async () => {
    posts = many(60);
    const pc = pcWith();
    refused = 3;
    expect(await pc.download(whole())).toMatchObject({ status: "failed", counts: { saved: 31 } });
    refused = undefined;
    expect(await pc.update()).toMatchObject({ status: "done" });
    expect(missing()).toBe(0);

    posts.push(...Array.from({ length: 40 }, (_, n) => postAt(9 - n / 10)));
    refused = "first";
    expect(await pc.update({ parallel: 4, retries: 1 })).toMatchObject({ status: "failed" });
    expect(missing()).toBeGreaterThan(0);
    refused = undefined;
    expect(await pc.update()).toMatchObject({ status: "done" });
    expect(missing()).toBe(0);

    posts.push(postAt(1), postAt(0.9), postAt(0.8), postAt(0.7), postAt(0.6), postAt(0.5));
    refused = "empty";
    expect(await pc.update({ parallel: 2 })).toMatchObject({ status: "failed" });
    refused = undefined;
    await pc.update();
    expect(missing()).toBe(0);

    posts = [];
    expect(await pcWith().download(whole())).toMatchObject({ status: "done", counts: { failed: 0 }, newestPostId: "0" });
  });

  it("isn't ended by a post on top that is here already", async () => {
    posts = [...many(20), postAt(100, { photos: 30 })];
    const pc = pcWith();
    await pc.download(whole());
    pinned = posts.at(-1);
    posts.push(postAt(3, { photos: 1 }), postAt(2, { photos: 1 }));
    expect(await pc.download(whole({ abortAfterSkipped: 20 }))).toMatchObject({ status: "done", counts: { saved: 2 } });
    expect(missing()).toBe(0);
    posts.push(postAt(1));
    await pc.update();
    expect([asked.lists, asked.posts.length, missing()]).toEqual([1, 1, 0]);
  });

  it("isn't ended either by a post that is half here and tried again", async () => {
    posts = [...many(5), postAt(100, { photos: 30, trouble: "file" })];
    const pc = pcWith();
    expect(await pc.download(whole())).toMatchObject({ status: "failed", sawAll: true, counts: { saved: 1 + 5 + 29 } });
    delete posts.at(-1)!.trouble;
    posts.push(postAt(2));
    expect(await pc.download(whole({ abortAfterSkipped: 20 }))).toMatchObject({ status: "done", counts: { failed: 0 } });
    expect([missing(), entries().filter((entry) => entry.startsWith("tiktokmissed"))]).toEqual([0, []]);
    expect(entries().filter((entry) => entry.startsWith(`tiktok${posts.at(-2)!.id}_`))).toHaveLength(30);
  });

  it("goes on missing the photos of a post when the videos were looked through without trouble", async () => {
    const album = postAt(15, { photos: 3, trouble: "page" });
    posts = [...many(5), album];
    const pc = pcWith();
    // The page opens again before the videos' turn.
    healsAfter = 2;
    const run = await pc.download(whole({ abortAfterSkipped: 20 }));
    expect(run.steps.map(({ label }) => label)).toEqual(["images", "videos"]);
    expect(run).toMatchObject({ status: "done", counts: { failed: 1 } });
    expect(missing()).toBe(1);
    posts.push(postAt(2));
    expect(await pc.update()).toMatchObject({ status: "done", counts: { saved: 4, failed: 0 } });
    expect([missing(), entries().filter((entry) => entry.startsWith("tiktokmissed"))]).toEqual([0, []]);
  });

  it("looks for the videos of posts too that only the photos' download has noted down", async () => {
    posts = many(10);
    const pc = pcWith();
    await pc.download(whole());
    posts.push(...Array.from({ length: 6 }, (_, n) => postAt(6 - n, { trouble: "page" })));
    // It ends among the photos.
    expect(await pc.download(whole({ abortAfterSkipped: 20 }))).toMatchObject({ status: "failed" });
    const noted = (kind: string) => entries().filter((entry) => entry.startsWith("tiktokmissed") && entry.includes(kind)).length;
    expect([noted("images"), noted("videos")]).toEqual([5, 0]);
    expect(await pc.update()).toMatchObject({ status: "done" });
    expect([noted("images"), noted("videos"), missing()]).toEqual([6, 6, 6]);
  });

  it("fails when TikTok stops giving posts midway, and the next one goes on from there", async () => {
    posts = many(60);
    for (const post of posts.slice(20)) post.trouble = "page";
    const pc = pcWith();
    expect(await pc.download(whole())).toMatchObject({ status: "failed", counts: { saved: 21 } });
    expect(asked.posts.filter((id, at) => asked.posts.indexOf(id) === at)).toHaveLength(25);
    for (const post of posts) delete post.trouble;
    expect(await pc.update()).toMatchObject({ status: "done", counts: { saved: 40 } });
    expect(missing()).toBe(0);
  });

  const ends = () => entries().filter((entry) => entry.startsWith("tiktokend_"));
  /** As if what is noted down had been so many hours earlier. */
  const hoursPass = (hours: number) => {
    const db = new DatabaseSync(archive());
    for (const entry of ends().filter((one) => !one.includes("_seen_"))) {
      const parts = entry.split("_");
      db.prepare("UPDATE archive SET entry = ? WHERE entry = ?").run([...parts.slice(0, -1), Number(parts.at(-1)) - hours * 3600].join("_"), entry);
    }
    db.close();
  };

  it("doesn't take it for the end when TikTok says too soon that there is nothing more", async () => {
    for (const words of [{ itemList: [], hasMorePrevious: false }, { hasMore: false }]) {
      posts = many(60);
      const pc = pcWith();
      noMore = { from: 3, words };
      expect(await pc.download(whole())).toMatchObject({ status: "failed", counts: { saved: 31 } });
      noMore = undefined;
      expect(await pc.update()).toMatchObject({ status: "done" });
      expect(missing()).toBe(0);

      posts.push(...Array.from({ length: 40 }, (_, n) => postAt(9 - n / 10)));
      noMore = { from: 2, words };
      expect(await pc.update()).toMatchObject({ status: "failed", counts: { saved: 15 } });
      noMore = undefined;
      expect(await pc.update()).toMatchObject({ status: "done" });
      expect([missing(), ends()]).toEqual([0, []]);
      await box.remove();
      box = await makeSandbox();
    }
  });

  it("looks again once a day where the last page has posts and the profile speaks of more, and stops at what is here in between", async () => {
    posts = many(40);
    noMore = { from: 2 };
    const pc = pcWith();
    expect(await pc.download(whole())).toMatchObject({ status: "done", newestPostId: "0" });
    expect(missing()).toBe(10);
    noMore = undefined;
    counted = 45;
    posts.push(postAt(3), postAt(2));
    expect(await pc.update()).toMatchObject({ status: "done", newestPostId: "0" });
    expect([asked.lists, asked.posts.length, missing()]).toEqual([1, 2, 10]);
    hoursPass(21);
    expect(await pc.update()).toMatchObject({ status: "done", newestPostId: "0" });
    // The whole list, and only the posts from the doubtful end on.
    expect([asked.lists, asked.posts.length, missing()]).toEqual([3, 11, 0]);
    // Three posts that nobody is shown: believed on the third day, and one page is enough from then on.
    for (const [hours, lists, newest] of [[1, 1, "0"], [21, 3, "0"], [1, 1, "0"], [21, 3, posts.at(-1)!.id], [1, 1, posts.at(-1)!.id]] as const) {
      hoursPass(hours);
      expect(await pc.update()).toMatchObject({ status: "done", newestPostId: newest });
      expect([asked.lists, asked.posts.length]).toEqual([lists, lists === 1 ? 0 : 1]);
    }
    expect(ends()).toEqual([]);
  });

  it("takes a post that the list gives no day for none of the oldest, when it notes down how far it went", async () => {
    posts = many(20);
    const oldest = posts.at(-1)!;
    posts.push({ ...postAt(40), at: 0 });
    counted = 25;
    const pc = pcWith();
    expect(await pc.download(whole())).toMatchObject({ status: "done" });
    expect(missing()).toBe(0);
    expect(ends().join()).toContain(String(oldest.at));
    expect(ends().filter((entry) => /_0(_|$)/.test(entry.replace("tiktokend", "")))).toEqual([]);
  });

  it("believes an end that moves up every day, in an account that deletes its oldest posts", async () => {
    for (const all of [false, true]) {
      posts = many(20);
      const pc = pcWith();
      await pc.download(whole());
      const looks: string[] = [];
      for (let day = 0; day < 7; day += 1) {
        hoursPass(24);
        // All but the newest, with what an update stops at among them, or the oldest and that.
        posts = all ? [postAt(9 - day)] : [...posts.filter((post) => post.at > NOW - 9.9 * HOUR), postAt(9 - day), postAt(8.9 - day)].slice(-6);
        counted = posts.length + 2;
        looks.push((await pc.update()).status);
        expect(missing()).toBe(0);
      }
      expect(looks).toEqual(["failed", "failed", ...Array.from({ length: 5 }, () => "done")]);
      counted = undefined;
      await box.remove();
      box = await makeSandbox();
    }
  });

  it("knows what lies above a doubtful end and what doesn't, when posts are deleted, or a list ends too soon again", async () => {
    for (const again of [false, true]) {
      posts = many(40);
      noMore = { from: 1 };
      const pc = pcWith();
      expect(await pc.download(whole())).toMatchObject({ status: "done", counts: { saved: 16 } });
      if (again) {
        // Twenty-five that nobody saw between the two.
        posts.push(...Array.from({ length: 40 }, (_, n) => postAt(9 - n / 10)));
      } else {
        // Now the first page goes further down than what was saved, and the update stops before that.
        noMore = undefined;
        posts.splice(3, 5);
      }
      expect(await pc.update()).toMatchObject({ status: "done", newestPostId: "0" });
      expect([asked.lists, missing()]).toEqual([1, again ? 50 : 25]);
      noMore = undefined;
      hoursPass(21);
      expect(await pc.update()).toMatchObject({ status: "done" });
      expect(missing()).toBe(0);
      await box.remove();
      box = await makeSandbox();
    }
  });

  it("doesn't believe the next end that comes along because it believed one", async () => {
    posts = many(20);
    const pc = pcWith();
    await pc.download(whole());
    posts = [postAt(9)];
    counted = 3;
    for (const status of ["failed", "failed", "done"]) {
      hoursPass(21);
      expect(await pc.update()).toMatchObject({ status });
    }
    posts.push(...Array.from({ length: 40 }, (_, n) => postAt(8 - n / 10)));
    counted = undefined;
    noMore = { from: 2, words: { hasMore: false } };
    hoursPass(21);
    await pc.update();
    expect(missing()).toBe(25);
    noMore = undefined;
    expect(await pc.update()).toMatchObject({ status: "done" });
    expect(missing()).toBe(0);
  });

  it("isn't kept from what is under a doubtful end by Stop when caught up, on the PC and the phone", async () => {
    for (const media of ["all", "images", "videos"] as const) {
      for (const phone of [false, true]) {
        posts = Array.from({ length: 60 }, (_, n) => postAt(n + 10, { photos: n % 2 ? 2 : 0 }));
        counted = 65;
        noMore = { from: 3 };
        const pc = pcWith();
        const take = (more: Partial<JobSpec["advanced"]> = {}) => ({ ...whole(more), media });
        const wanted = () => posts.filter((post) => !has(post) && (media === "all" || Boolean(post.photos) === (media === "images"))).length;
        if (phone) expect(await onPhone(take())).toBe(0);
        else expect(await pc.download(take())).toMatchObject({ status: "done", newestPostId: "0" });
        expect(wanted()).toBe(media === "all" ? 15 : media === "images" ? 8 : 7);
        noMore = undefined;
        posts.push(postAt(3, { photos: 1 }), postAt(2));
        const caughtUp = take({ abortAfterSkipped: 20 });
        if (phone) expect(await onPhone(caughtUp)).toBe(0);
        else expect(await pc.download(caughtUp)).toMatchObject({ status: "done", newestPostId: "0" });
        hoursPass(21);
        if (phone) expect(await onPhone(caughtUp)).toBe(0);
        else expect(await pc.update()).toMatchObject({ status: "done" });
        expect(wanted()).toBe(0);
        await box.remove();
        box = await makeSandbox();
      }
    }
  });

  it("believes an end that stays where it is, on different days, when the post to stop at was deleted", async () => {
    posts = many(20);
    const pc = pcWith();
    await pc.download(whole());
    counted = null;
    posts = [postAt(3), postAt(2)];
    const looks: string[] = [];
    for (const hours of [0, 0, 1, 21, 21]) {
      hoursPass(hours);
      looks.push((await pc.update()).status);
    }
    expect(looks).toEqual(["failed", "failed", "failed", "failed", "done"]);
    await pc.update();
    expect([asked.lists, missing(), ends()]).toEqual([1, 0, []]);

    // An account that took everything down, for as long as it stays so.
    posts = [];
    counted = 0;
    looks.length = 0;
    for (const hours of [0, 21, 21, 0, 21]) {
      hoursPass(hours);
      looks.push((await pc.update()).status);
    }
    expect(looks).toEqual(["failed", "failed", "done", "done", "done"]);
    posts = [postAt(1)];
    counted = undefined;
    await pc.update();
    expect(missing()).toBe(0);
  });

  it("gets past 30 posts in a row that don't open in six downloads on one day, and gets all of them once they do", async () => {
    posts = many(45);
    for (const post of posts.slice(5, 35)) post.trouble = "page";
    const pc = pcWith();
    const looks: string[] = [];
    while (looks.at(-1) !== "done" && looks.length < 20) looks.push((await pc.download(whole())).status);
    expect([looks.length, missing()]).toEqual([7, 30]);
    for (const post of posts) delete post.trouble;
    const db = new DatabaseSync(archive());
    db.exec(`UPDATE archive SET entry = substr(entry, 1, instr(entry, 's_')) || '_3_${NOW - 25 * HOUR}_0' WHERE entry LIKE 'tiktokmissed_%'`);
    db.close();
    expect(await pc.update()).toMatchObject({ status: "done" });
    expect(missing()).toBe(0);
  });

  it("says that the list reached its stop only when it was left there, and the PC makes nothing of it", async () => {
    const stop = "[grabberX][info] The list reached its stop";
    const after = async (more: Partial<JobSpec["advanced"]> = {}) => {
      const said: string[] = [];
      const code = await onPhone(whole(more), said);
      return [code, said.join("\n").split(/\r?\n/).filter((line) => line === stop).length];
    };
    posts = many(60);
    const sincePostId = posts[0]!.id;
    // Read to its end, refused, and broken off, which older versions end with 1.
    const failed = expect.toSatisfy((code: number) => code > 0);
    expect(await after()).toEqual([0, 0]);
    posts.push(...Array.from({ length: 40 }, (_, n) => postAt(9 - n / 10)));
    refused = 2;
    expect(await after({ sincePostId })).toEqual([failed, 0]);
    refused = undefined;
    listEnds = 3;
    expect(await after({ sincePostId })).toEqual([failed, 0]);
    listEnds = Infinity;
    // Posts stop opening halfway down.
    posts.push(...Array.from({ length: 6 }, (_, n) => postAt(3 - n / 10, { trouble: "page" })));
    expect(await after({ sincePostId })).toEqual([failed, 0]);
    for (const post of posts) delete post.trouble;
    expect(await after({ sincePostId })).toEqual([0, 1]);
    expect(missing()).toBe(0);
    // Also where the list ends on the page with the post it stops at.
    posts = posts.slice(0, 9);
    expect(await after({ sincePostId: posts[0]!.id })).toEqual([0, 1]);
    process.env.GRABBERX_TEST_OTHER_LIST = "1";
    try {
      expect(await after({ sincePostId: posts[0]!.id })).toEqual([0, 1]);
    } finally {
      delete process.env.GRABBERX_TEST_OTHER_LIST;
    }
    // All of it came out since, or so it seems.
    expect((await after({ sincePostId: postAt(400).id }))[1]).toBe(0);

    const events = [stop, `[2/4] ${stop}`].map((line) => parseLine("stderr", line));
    expect(events).toEqual([stop, `[2/4] ${stop}`].map((line) => ({ t: "log", level: "info", line })));
  });

  it("gets past posts that never open, however many stand together", async () => {
    posts = many(40);
    for (const post of posts.slice(10, 22)) post.trouble = "page";
    const pc = pcWith();
    const ends: string[] = [];
    while (ends.at(-1) !== "done" && ends.length < 20) ends.push((await pc.download(whole())).status);
    expect(ends.at(-1)).toBe("done");
    expect(missing()).toBe(12);
    // TikTok says these are gone, which is an answer.
    for (const post of posts) delete post.trouble;
    posts.push(...Array.from({ length: 40 }, (_, n) => postAt(n + 10.5, n < 15 ? { trouble: 10204 } : {})));
    expect(await pc.download(whole())).toMatchObject({ status: "done", counts: { failed: 15 } });
  });

  it("fails when gallery-dl lists in its own way and the list breaks off", async () => {
    process.env.GRABBERX_TEST_OTHER_LIST = "1";
    try {
      posts = many(60);
      const pc = pcWith();
      for (const trouble of ["ends", "says no"]) {
        listEnds = trouble === "ends" ? 3 : Infinity;
        refused = trouble === "ends" ? undefined : 3;
        expect(await pc.download(whole())).toMatchObject({ status: "failed" });
        expect(missing()).toBe(30);
      }
      refused = undefined;
      expect(await pc.update()).toMatchObject({ status: "done" });
      expect([asked.lists, missing()]).toEqual([4, 0]);
    } finally {
      delete process.env.GRABBERX_TEST_OTHER_LIST;
    }
  });

  it("fails when it can't note down what is missing", async () => {
    posts = many(20);
    const pc = pcWith();
    await pc.download(whole());
    const db = new DatabaseSync(archive());
    db.exec("CREATE TRIGGER full BEFORE INSERT ON archive WHEN NEW.entry LIKE 'tiktokmissed%' BEGIN SELECT RAISE(ABORT, 'full'); END");
    const broken = postAt(3, { trouble: "page" });
    posts.push(broken, postAt(2));
    expect(await pc.update()).toMatchObject({ status: "failed", counts: { saved: 1 } });
    db.exec("DROP TRIGGER full");
    db.close();
    delete broken.trouble;
    expect(await pc.update()).toMatchObject({ status: "done" });
    expect(missing()).toBe(0);
  });

  it("doesn't read the whole account again for a file that never comes", async () => {
    posts = many(60);
    posts[30]!.trouble = "file";
    const pc = pcWith();
    expect(await pc.download(whole())).toMatchObject({ status: "failed", sawAll: true, newestPostId: posts[0]!.id });
    const ends: [string, number, number][] = [];
    for (let day = 0; day < 4; day += 1) {
      posts.push(postAt(4 - day));
      const { status, counts } = await pc.update();
      ends.push([status, counts.saved, asked.lists]);
    }
    expect(ends).toEqual([["failed", 1, 1], ["failed", 1, 1], ["done", 1, 1], ["done", 1, 1]]);
    expect(missing()).toBe(1);
    // With two downloads at once both have to have seen their share.
    posts.push(postAt(0.5));
    expect(await pcWith().download(whole({ parallel: 2 }))).toMatchObject({ status: "done" });
  });

  it("shares the posts out between downloads at once: each is opened by one of them, also when a post can't be read", async () => {
    posts = many(50);
    posts[4]!.trouble = 10204;
    const pc = pcWith();
    expect(await pc.download(whole({ parallel: 4 }))).toMatchObject({ status: "done", counts: { saved: 50, failed: 1 } });
    expect([asked.posts.length, new Set(asked.posts).size, missing()]).toEqual([50, 50, 1]);
    delete posts[4]!.trouble;
    posts.push(postAt(2), postAt(1));
    expect(await pc.update({ parallel: 4 })).toMatchObject({ status: "done", counts: { saved: 3 } });
    expect([asked.lists, asked.posts.length, missing()]).toEqual([4, 3, 0]);
  });
});

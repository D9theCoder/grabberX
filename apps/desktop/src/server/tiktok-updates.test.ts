import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
      html({ "webapp.user-detail": { userInfo: { user: { ...author, avatarLarger: `${origin}/file/me/face.jpg` } } }, "webapp.app-context": {} });
    } else if (url.pathname === "/api/creator/item_list/") {
      asked.lists += 1;
      if (asked.lists >= listEnds) return void response.writeHead(200).end("");
      const before = Number(url.searchParams.get("cursor"));
      const left = posts.filter((post) => post.at * 1000 < before).sort((a, b) => b.at - a.at);
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ itemList: left.slice(0, PAGE).map(itemOf), hasMorePrevious: left.length > PAGE }));
    } else if (url.pathname.startsWith("/@alice/video/")) {
      const post = posts.find(({ id }) => id === url.pathname.split("/").at(-1))!;
      asked.posts.push(post.id);
      if (post.trouble === "page") response.writeHead(200).end("<p>Try again</p>");
      else html({ "webapp.video-detail": typeof post.trouble === "number" ? { statusCode: post.trouble } : { itemInfo: { itemStruct: itemOf(post) } } });
    } else {
      const trouble = posts.find(({ id }) => url.pathname.includes(id))?.trouble;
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

/** The phone's own arguments, with its reader named on the command line, where the phone has it built in. */
async function onPhone(spec: JobSpec): Promise<number | null> {
  forget();
  let code: number | null = 0;
  for (const argv of phoneSteps(spec, { root: box.media, archives: join(box.media, "alice"), parts: join(box.media, "parts") })) {
    argv[argv.indexOf("--download-archive") + 1] = archive();
    code = (await start({ exe: exe!, argv: ["-X", extractors, ...argv], cwd: box.media, onEvent: () => {}, onRaw: () => {} }).done).exitCode || code;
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
    forget();
    const budget = new RequestBudget(Date.now, () => 0);
    budgets.push(budget);
    const checker = new UpdateChecker({
      startProcess: start, budget,
      listAccounts: async () => [{ folder: "alice", layout: "byType" } as LibraryEntry],
      listRuns: async () => pc.runs,
      getSettings: async () => settings(),
      isActive: () => false,
      pauseAccount: async () => {},
      pageReader: async () => ({ extractors }),
    });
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
    db.exec(`UPDATE archive SET entry = 'tiktokmissed_${gone.id}_3_${NOW - 25 * HOUR}_0' WHERE entry LIKE 'tiktokmissed_%'`);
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

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { endMessage } from "@grabberx/shared/lib/run-copy";
import type { JobSpec, LibraryEntry, Run, RunEvent, Settings } from "@grabberx/shared/lib/spec";
import type { ProcessResult, StartProcess } from "@/server/runner";
import type { BrowsePage } from "@/server/browse-page";
import type { RunQueue } from "@/server/run-queue";
import { passedChecks, waitForCheck } from "@/server/own-browser";
import type { AskPerson } from "@/server/own-browser";
import { findFirefox } from "@/server/page-reader";
import { RequestBudget } from "@/server/request-budget";
import { UpdateChecker } from "@/server/update-check";
import { checkStore } from "@/server/update-check-store";
import { deferred, fileSandbox, jobSpec, listen, makeSandbox, runOf, settingsOf } from "@/test/kit";
import type { Sandbox } from "@/test/kit";

const root = resolve(__dirname, "../../../..");
const extractors = join(root, "scripts", "extractors");
const reader = { extractors, ffmpeg: "C:\\ffmpeg.exe" };
const exe = [process.env.GATHER_GALLERY_DL, join(root, "build", "gallery-dl", "gallery-dl.exe"), "C:\\tools\\gallery-dl.exe"].find(
  (path) => path && existsSync(path),
);
const unsupported = (url: string): RunEvent => ({ t: "log", level: "error", line: `[gallery-dl][error] Unsupported URL '${url}'` });

fileSandbox();
let queueModule: typeof import("@/server/run-queue");
let startProcess: StartProcess;
let box: Sandbox;
const budgets: RequestBudget[] = [];

beforeAll(async () => {
  queueModule = await import("@/server/run-queue");
  ({ startProcess } = await import("@/server/runner"));
});
beforeEach(async () => {
  box = await makeSandbox();
  checkStore.state = { status: "idle" };
});
afterEach(async () => {
  await Promise.all(budgets.splice(0).map((budget) => budget.flush()));
  await box.remove();
});

const pageSpec = (url: string, overrides: Partial<JobSpec> = {}, advanced: Partial<JobSpec["advanced"]> = {}) =>
  jobSpec({ site: "url", account: url, folder: "acct", media: "all", ...overrides }, { cookies: { browser: "none" }, ...advanced });

function queueWith(
  start: StartProcess,
  settings: Partial<Settings> = {},
  pageReader = async (): Promise<typeof reader | null> => reader,
  browser: () => BrowsePage | null = () => null,
  askPerson: AskPerson = async () => "none",
): RunQueue {
  return new queueModule.RunQueue({
    getSettings: async () => settingsOf({ mediaRoot: box.media, cookies: { browser: "none" }, ...settings }),
    startProcess: start,
    probeTotal: async () => undefined,
    pageReader,
    browser,
    askPerson,
    staggerMs: 0,
  });
}

async function finished(queue: RunQueue, spec: JobSpec): Promise<Run> {
  const run = await queue.enqueue(spec);
  return (await queue.waitFor(run.id))!;
}

/** A gallery-dl that knows no site, but can read a page. */
function fakeGalleryDl(events: RunEvent[] = [], exitCode = 0) {
  const calls: string[][] = [];
  const start: StartProcess = ({ argv, onEvent }) => {
    calls.push(argv);
    const url = argv.at(-1)!;
    const reads = url.startsWith("page:");
    for (const event of reads ? events : [unsupported(url)]) onEvent(event);
    const result: ProcessResult = { exitCode: reads ? exitCode : 64 };
    return { pid: calls.length, done: Promise.resolve(result), stop: async () => {} };
  };
  return { calls, start };
}

describe("a site gallery-dl doesn't know", () => {
  const url = "https://niche.example/gallery?id=1&login=2";

  it("has its page read instead, and the refusal is not a failed file", async () => {
    const { calls, start } = fakeGalleryDl([{ t: "file", kind: "saved", path: "a.jpg" }]);
    const run = await finished(queueWith(start), pageSpec(url));
    expect(run).toMatchObject({ status: "done", exitCode: 0, counts: { saved: 1, skipped: 0, failed: 0 } });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.slice(0, 2)).toEqual(["-X", extractors]);
    expect(calls[1]).toContain("extractor.page.ffmpeg=C:\\ffmpeg.exe");
    expect(calls[1]!.at(-1)).toBe(`page:${url}`);
    expect(run.steps.map((step) => step.argv)).toEqual([calls[1]]);
  });

  it("goes by the name of the Firefox whose cookies it takes, and only then", async () => {
    const firefox = { name: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:160.0) Gecko/20100101 Firefox/160.0", profile: "C:\\p" };
    for (const browser of ["firefox", "chrome", "none"] as const) {
      const { calls, start } = fakeGalleryDl([{ t: "file", kind: "saved", path: "a.jpg" }]);
      await finished(queueWith(start, {}, async () => ({ ...reader, firefox })), pageSpec(url, {}, { cookies: { browser } }));
      expect(calls[1]!.includes(`extractor.page.user-agent=${firefox.name}`)).toBe(browser === "firefox");
    }
  });

  it("takes that from the Firefox profile used last", async () => {
    const profiles = join(box.home, "Profiles");
    expect(await findFirefox(profiles)).toBeUndefined();
    for (const [name, version, day] of [["old", "140.0.2", 1], ["new", "160.0", 2], ["empty", null, 3]] as const) {
      await mkdir(join(profiles, name), { recursive: true });
      if (!version) continue;
      await writeFile(join(profiles, name, "compatibility.ini"), `[Compatibility]\r\nLastVersion=${version}_2026/2026\r\n`);
      await writeFile(join(profiles, name, "cookies.sqlite"), "");
      await utimes(join(profiles, name, "cookies.sqlite"), day, day);
    }
    expect(await findFirefox(profiles)).toEqual({ name: expect.stringContaining("Firefox/160.0"), profile: join(profiles, "new") });
  });

  it("reads the page once for a parallel download and for both of its steps", async () => {
    const { calls, start } = fakeGalleryDl();
    const run = await finished(queueWith(start), pageSpec(url, {}, { parallel: 4, range: 8 }));
    expect(run).toMatchObject({ status: "done", counts: { failed: 0 } });
    expect(calls.slice(0, 4).every((argv) => argv.at(-1) === url)).toBe(true);
    expect(calls.slice(4).map((argv) => argv.at(-1))).toEqual([`page:${url}`, `page:${url}`]);
  });

  it("stays stopped when Stop lands before the page is read", async () => {
    const { calls, start } = fakeGalleryDl();
    const looking = deferred();
    const found = deferred();
    const queue = queueWith(start, {}, async () => {
      looking.resolve();
      await found.promise;
      return reader;
    });
    const { id } = await queue.enqueue(pageSpec(url));
    await looking.promise;
    const stopped = queue.stop(id);
    found.resolve();
    await stopped;
    expect(queue.get(id)?.status).toBe("stopped");
    expect(calls).toHaveLength(1);
  });

  it("says so when the page has nothing either, or there is no page reader", async () => {
    const nothing = { t: "log", level: "error", line: "[page][error] No photos or videos found on this page" } as const;
    const { start } = fakeGalleryDl([nothing], 4);
    for (const queue of [queueWith(start), queueWith(start, {}, async () => null)]) {
      const run = await finished(queue, pageSpec(url));
      expect(run).toMatchObject({ status: "failed", errorKind: "unsupported", counts: { failed: 1 } });
      expect(endMessage(run, "")?.text).toContain("No photos or videos were found on this page.");
    }
  });
});

describe("a page that needs a browser", () => {
  const url = "https://checked.example/gallery";
  const challenge: RunEvent = { t: "log", level: "error", line: `[page][error] ChallengeError: Cloudflare challenge (403 Forbidden) for '${url}'` };

  /** A gallery-dl whose page reader meets a check, unless it is handed what a browser saw. */
  function checked() {
    const calls: string[][] = [];
    const start: StartProcess = ({ argv, onEvent }) => {
      calls.push(argv);
      const reads = argv.at(-1)!.startsWith("page:");
      const seen = argv.some((arg) => arg.startsWith("extractor.page.saved="));
      onEvent(!reads ? unsupported(url) : seen ? { t: "file", kind: "saved", path: "a.jpg" } : challenge);
      return { pid: calls.length, done: Promise.resolve({ exitCode: seen ? 0 : reads ? 8 : 64 }), stop: async () => {} };
    };
    return { calls, start };
  }
  const queueOf = (start: StartProcess, browse: BrowsePage, askPerson?: AskPerson) => queueWith(start, {}, undefined, () => browse, askPerson);

  it("is read by the browser window, and what the window saw is removed afterwards", async () => {
    const { calls, start } = checked();
    let removed = 0;
    const asked: unknown[] = [];
    const run = await finished(queueOf(start, async (address) => {
      asked.push(address);
      return { file: "C:\\temp\\page.json", remove: async () => void (removed += 1) };
    }), pageSpec(url));
    expect(run).toMatchObject({ status: "done", counts: { saved: 1, failed: 0 } });
    expect(asked).toEqual([url]);
    expect(calls).toHaveLength(3);
    expect(calls[2]!.slice(-3)).toEqual(["-o", "extractor.page.saved=C:\\temp\\page.json", `page:${url}`]);
    expect(removed).toBe(1);
  });

  it("opens in the person's own browser, and goes on by itself once the check is passed there", async () => {
    let passed = false;
    const calls: string[] = [];
    const start: StartProcess = ({ argv, onEvent }) => {
      const reads = argv.at(-1)!.startsWith("page:");
      calls.push(argv.at(-1)!);
      onEvent(!reads ? unsupported(url) : passed ? { t: "file", kind: "saved", path: "a.jpg" } : challenge);
      return { pid: calls.length, done: Promise.resolve({ exitCode: !reads ? 64 : passed ? 0 : 8 }), stop: async () => {} };
    };
    const opened: string[] = [];
    const run = await finished(queueOf(start, async () => "check", async (address) => {
      opened.push(address);
      passed = true;
      return "passed";
    }), pageSpec(url));
    expect(run).toMatchObject({ status: "done", counts: { saved: 1, failed: 0 } });
    expect(opened).toEqual([url]);
    expect(calls).toEqual([url, `page:${url}`, `page:${url}`]);
  });

  it("opens it once only, and fails when the check wasn't passed or can't be seen", async () => {
    for (const [answer, starts] of [["passed", 3], ["waited", 3], ["opened", 2], ["none", 2]] as const) {
      let opened = 0;
      const { calls, start } = checked();
      const run = await finished(queueOf(start, async () => "check", async () => {
        opened += 1;
        return answer;
      }), pageSpec(url));
      expect(run).toMatchObject({ status: "failed", errorKind: "browserCheck", counts: { failed: 1 } });
      expect([opened, calls.length]).toEqual([1, starts]);
    }
  });

  it("stops waiting for the person on Stop", async () => {
    const waiting = deferred();
    const queue = queueOf(checked().start, async () => "check", (_url, _cookies, signal) => new Promise((resolve) => {
      signal.addEventListener("abort", () => resolve("waited"));
      waiting.resolve();
    }));
    const { id } = await queue.enqueue(pageSpec(url));
    await waiting.promise;
    await queue.stop(id);
    expect(queue.get(id)?.status).toBe("stopped");
  });

  it("says nothing of a check the hidden window met after files were saved", async () => {
    let opened = 0;
    const start: StartProcess = ({ argv, onEvent }) => {
      const reads = argv.at(-1)!.startsWith("page:");
      if (!reads) onEvent(unsupported(url));
      else {
        onEvent({ t: "file", kind: "saved", path: "a.jpg" });
        onEvent({ t: "log", level: "info", line: "[page][info] A browser may see more of this page" });
      }
      return { pid: 1, done: Promise.resolve({ exitCode: reads ? 0 : 64 }), stop: async () => {} };
    };
    const run = await finished(queueOf(start, async () => "check", async () => {
      opened += 1;
      return "passed";
    }), pageSpec(url));
    expect(run).toMatchObject({ status: "done", counts: { saved: 1, failed: 0 } });
    expect(opened).toBe(0);
  });

  it("starts the player of a video page before it takes any pictures, and takes them when that fails", async () => {
    const held: RunEvent = { t: "log", level: "error", line: "[page][error] A browser has to start the player of this page first" };
    for (const window of ["reads it", "fails"] as const) {
      const calls: string[][] = [];
      const start: StartProcess = ({ argv, onEvent }) => {
        calls.push(argv);
        const reads = argv.at(-1)!.startsWith("page:");
        const holds = argv.includes("extractor.page.hold=always") && !argv.some((arg) => arg.startsWith("extractor.page.saved="));
        onEvent(!reads ? unsupported(url) : holds ? held : { t: "file", kind: "saved", path: "a.jpg" });
        return { pid: calls.length, done: Promise.resolve({ exitCode: !reads ? 64 : holds ? 4 : 0 }), stop: async () => {} };
      };
      const run = await finished(queueOf(start, async () => (window === "fails" ? "failed" : { file: "C:\\page.json", remove: async () => {} })), pageSpec(url));
      expect(run).toMatchObject({ status: "done", counts: { saved: 1, failed: 0 } });
      expect(calls).toHaveLength(3);
      expect(calls[2]!.includes("extractor.page.saved=C:\\page.json")).toBe(window === "reads it");
    }
  });

  it("sees a check passed in an open Firefox, for this site only", async () => {
    const profile = join(box.home, "looked-at");
    await mkdir(profile);
    const firefox = new DatabaseSync(join(profile, "cookies.sqlite"));
    const never = new AbortController().signal;
    try {
      firefox.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE moz_cookies (name, value, host)");
      const add = firefox.prepare("INSERT INTO moz_cookies VALUES (?, ?, ?)");
      add.run("cf_clearance", "old", ".checked.example");
      const before = await passedChecks(profile, "www.checked.example");
      expect(before).toContain("old");
      add.run("cf_clearance", "x", "elsewhere.example");
      add.run("session", "x", "www.checked.example");
      expect(await waitForCheck(profile, "www.checked.example", before, never, 100, 20)).toBe(false);
      const waiting = waitForCheck(profile, "www.checked.example", before, never, 10_000, 20);
      firefox.exec("UPDATE moz_cookies SET value = 'new' WHERE value = 'old'");
      expect(await waiting).toBe(true);
    } finally {
      firefox.close();
    }
  });

  it("asks nobody for a scheduled run or a phone's, and says what to do", async () => {
    for (const options of [{ scheduled: true }, { remote: true }]) {
      let opened = 0;
      const queue = queueOf(checked().start, async () => "check", async () => {
        opened += 1;
        return "passed";
      });
      const { id } = await queue.enqueue(pageSpec(url), options);
      const run = (await queue.waitFor(id))!;
      expect(run).toMatchObject({ status: "failed", errorKind: "browserCheck", counts: { failed: 1 } });
      expect(opened).toBe(0);
      expect(endMessage(run, "")?.text).toContain("Run it again on this PC");
    }
  });

  it("closes the window on Stop", async () => {
    const opened = deferred();
    const queue = queueOf(checked().start, (_url, { signal }) => new Promise((resolve) => {
      signal.addEventListener("abort", () => resolve("check"));
      opened.resolve();
    }));
    const { id } = await queue.enqueue(pageSpec(url));
    await opened.promise;
    await queue.stop(id);
    expect(queue.get(id)?.status).toBe("stopped");
  });
});

describe.skipIf(!exe)("the page reader in the real gallery-dl", { timeout: 60_000 }, () => {
  const png = (name: string) => Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from(name)]);
  const asked: string[] = [];
  const sent = new Map<string, { agent?: string; cookie?: string }>();
  let extra = "";
  let site: Awaited<ReturnType<typeof listen>>;
  let origin = "";

  const pages: Record<string, (() => string) | undefined> = {
    "/gallery": () => `<title>Set</title><meta property="og:image" content="/social-card.jpg">
      <header><img src="/top/banner.jpg"></header>
      <article><header><img src="/hero.jpg" width="900"></header>
      <img src="/img/one-300x200.jpg" srcset="/img/one-300x200.jpg 300w, /img/one-1024x683.jpg 1024w, /img/one.jpg 2000w">
      <a href="/full/two.png"><img src="/thumbs/two.png"></a>
      <img data-src="/lazy/100%25 three.jpg" src="data:image/gif;base64,R0lGOD">
      <img src="/wp-content/uploads/four-300x200.jpg"><img src="/wp-content/uploads/gone-300x200.jpg">
      <img src="/a/1.jpg"><img src="/b/1.jpg">
      <img src="/avatar.jpg"><img src="/tiny.jpg" width="32" height="32"><img src="/drawing.svg">
      <img src="http://127.0.0.2:1/router.jpg"><img src="http://192.168.1.1/reboot.jpg">
      ${extra}</article><aside><img src="/ad.jpg"></aside><footer><img src="/foot.jpg"></footer>`,
    "/watch": () => `<title>50% off: a clip</title><img src="/poster.jpg" width="900"><video src="/clip.mp4"></video>`,
    "/guarded": () => `<title>A guarded clip</title><img src="/poster.jpg" width="900"><video src="/guarded/clip.mp4"></video>`,
    "/player": () => `<title>Drawn by scripts</title><div class="main video-player"></div><img src="/other.jpg" width="900">`,
    "/app": () => `<div id="root"></div><script>window.data = {"image":"${origin.replaceAll("/", "\\/")}\\/data\\/five.jpg"}</script>`,
    "/empty": () => "<p>Nothing here</p>",
    "/list": () => `<img src="/l/1.jpg"><a class="next" href="/list?page=2">More</a><a rel="next" href="/another-post">Next post</a>`,
    "/list?page=2": () => `<img src="/l/2.jpg"><a href="/list">1</a><a href="/list?page=3">3</a>`,
    "/list?page=3": () => `<img src="/l/3.jpg"><img src="/l/1.jpg"><a href="/list?page=2">2</a>`,
    "/another-post": () => `<img src="/l/other.jpg">`,
  };

  beforeAll(async () => {
    site = await listen((request, response) => {
      const path = request.url!;
      asked.push(path);
      sent.set(path, { agent: request.headers["user-agent"], cookie: request.headers.cookie });
      if (path.startsWith("/guarded") && (request.headers.cookie !== "cf_clearance=new" || request.headers["user-agent"] !== "The person's Firefox")) {
        response.writeHead(403, { "content-type": "text/html" }).end("<title>Just a moment...</title>");
        return;
      }
      if (path.startsWith("/played") && request.headers.referer !== `${origin}/frame`) {
        response.writeHead(403).end();
        return;
      }
      const page = pages[path];
      const type = page ? "text/html" : path.endsWith(".mp4") ? "video/mp4" : "image/png";
      response.writeHead(path.includes("gone.jpg") ? 404 : 200, { "content-type": type });
      response.end(page ? page() : png(path));
    });
    origin = `http://127.0.0.1:${site.port}`;
  });
  afterAll(() => site.close());
  beforeEach(() => {
    asked.length = 0;
    extra = "";
  });

  const real = () => queueWith(startProcess, { galleryDlPath: exe! }, async () => ({ extractors }) as typeof reader);
  /** The names without the mark that keeps two files called 1.jpg apart. */
  const saved = async (folder: string) =>
    (await readdir(join(box.media, "acct", folder)).catch(() => [])).map((name) => name.replace(/_[0-9a-f]{8}(?=\.)/, "")).sort();

  it("saves each picture once, in its largest size, and skips it the next time", async () => {
    const queue = real();
    const run = await finished(queue, pageSpec(`${origin}/gallery`));
    // The bytes are a PNG's, so gallery-dl gives the files that type whatever their address says.
    expect(await saved("Image")).toEqual(["1.png", "1.png", "100 three.png", "four.png", "gone.png", "hero.png", "one.png", "two.png"]);
    expect(run).toMatchObject({ status: "done", counts: { saved: 8, skipped: 0, failed: 0 } });
    expect(asked).toEqual(expect.arrayContaining(["/img/one.jpg", "/full/two.png", "/wp-content/uploads/four.jpg"]));
    expect(asked.join(" ")).not.toMatch(/thumbs|-1024x683|router|reboot|avatar|tiny|banner|foot|ad\.jpg|social/);

    extra = '<img src="/new/six.jpg">';
    const again = await finished(queue, pageSpec(`${origin}/gallery`, {}, { abortAfterSkipped: 2 }));
    expect(again).toMatchObject({ status: "done", counts: { saved: 1, skipped: 8, failed: 0 } });
  });

  it("goes on to the pages after it, and an update stops at the first with nothing new", async () => {
    const queue = real();
    expect(await finished(queue, pageSpec(`${origin}/list`))).toMatchObject({ status: "done", counts: { saved: 3, skipped: 0 } });
    expect(await saved("Image")).toEqual(["1.png", "2.png", "3.png"]);
    asked.length = 0;
    expect(await finished(queue, pageSpec(`${origin}/list`, {}, { abortAfterSkipped: 20 }))).toMatchObject({ counts: { saved: 0, skipped: 1 } });
    expect(asked).not.toContain("/list?page=3");
  });

  it("takes what a browser window saw, with the cookies and name it had", async () => {
    const file = join(box.media, "page.json");
    const pages = [{ url: `${origin}/checked`, html: "<p></p>", seen: '<img src="/seen/1.jpg" width="900"><img src="/seen/face.jpg" width="96">', streams: [] }];
    await writeFile(file, JSON.stringify({ pages, userAgent: "A browser", cookies: [{ name: "passed", value: "yes", domain: "127.0.0.1", path: "/" }] }));
    const queue = queueWith(startProcess, { galleryDlPath: exe! }, async () => ({ extractors }) as typeof reader, () => async () => ({ file, remove: async () => {} }));
    expect(await finished(queue, pageSpec(`${origin}/empty`))).toMatchObject({ status: "done", counts: { saved: 1, failed: 0 } });
    expect(sent.get("/seen/1.jpg")).toEqual({ agent: "A browser", cookie: "passed=yes" });
  });

  it("takes what the page's player played, as the frame that played it, under the page's title", async () => {
    const file = join(box.media, "page.json");
    const streams = [1, 2].map((id) => ({ url: `${origin}/played/${id}/index.mp4`, referer: `${origin}/frame` }));
    await writeFile(file, JSON.stringify({ pages: [{ url: `${origin}/checked`, title: "Both: parts", html: '<img src="/other.jpg">', seen: "", streams, look: "a player" }], userAgent: "A browser", cookies: [] }));
    const queue = queueWith(startProcess, { galleryDlPath: exe! }, async () => ({ extractors }) as typeof reader, () => async () => ({ file, remove: async () => {} }));
    expect(await finished(queue, pageSpec(`${origin}/empty`))).toMatchObject({ status: "done", counts: { saved: 2, failed: 0 } });
    expect(await readdir(join(box.media, "acct", "Video"))).toEqual([expect.stringMatching(/^Both parts_\w{8}\.mp4$/), expect.stringMatching(/^Both parts_\w{8}\.mp4$/)]);
    expect(await saved("Image")).toEqual([]);
  });

  it("holds the pictures of a video page back until its player was started, but not those of photos", async () => {
    const asks = async (path: string, ...options: string[]) => {
      const { stdout } = await promisify(execFile)(exe!, ["--config-ignore", "-X", extractors, "-g", ...options.flatMap((option) => ["-o", option]), `page:${origin}${path}`]).catch((error: { stdout: string }) => error);
      return stdout.trim().split(/\s+/).filter(Boolean).length;
    };
    const hold = "extractor.page.hold=always";
    const first = "extractor.page.hold=first";
    expect(await Promise.all([asks("/player"), asks("/player", hold), asks("/player", first), asks("/player", first, "skip=abort:20"), asks("/player", hold, "extractor.page.videos=false"), asks("/list", hold)]))
      .toEqual([1, 0, 0, 1, 1, 3]);
  });

  it("has the cookies an open Firefox made last, for this site only", async () => {
    const profile = join(box.home, "profile");
    await mkdir(profile);
    // Open, as while Firefox runs: what is new stays in cookies.sqlite-wal.
    const firefox = new DatabaseSync(join(profile, "cookies.sqlite"));
    try {
      firefox.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE moz_cookies (name, value, host, path, originAttributes, creationTime)");
      const add = firefox.prepare("INSERT INTO moz_cookies VALUES (?, ?, ?, '/', ?, ?)");
      add.run("cf_clearance", "old", "127.0.0.1", "", 1);
      add.run("cf_clearance", "new", "127.0.0.1", "^partitionKey=%28http%2C127.0.0.1%29", 2);
      add.run("other", "x", "elsewhere.example", "", 3);
      add.run("container", "x", "127.0.0.1", "^userContextId=2", 4);
      await promisify(execFile)(exe!, ["--config-ignore", "-X", extractors, "-o", `extractor.page.firefox=${profile}`, "-d", box.media, `page:${origin}/gallery`]);
    } finally {
      firefox.close();
    }
    expect(sent.get("/img/one.jpg")?.cookie).toBe("cf_clearance=new");
  });

  it("finds and takes a video behind a check that was passed in Firefox", async () => {
    const profile = join(box.home, "passed");
    await mkdir(profile);
    const firefox = new DatabaseSync(join(profile, "cookies.sqlite"));
    try {
      firefox.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE moz_cookies (name, value, host, path, originAttributes, creationTime)");
      firefox.exec("INSERT INTO moz_cookies VALUES ('cf_clearance', 'new', '127.0.0.1', '/', '', 1)");
      await promisify(execFile)(exe!, ["--config-ignore", "-X", extractors, "-o", `extractor.page.firefox=${profile}`, "-o", "extractor.page.user-agent=The person's Firefox", "-o", 'directory=["acct","Video"]', "-d", box.media, `page:${origin}/guarded`]);
    } finally {
      firefox.close();
    }
    expect(await saved("Video")).toEqual([expect.stringMatching(/^A guarded clip.*\.mp4$/)]);
  });

  it("takes the video of a page that has one, under a name the library can show", async () => {
    const run = await finished(real(), pageSpec(`${origin}/watch`));
    expect(run).toMatchObject({ status: "done", counts: { saved: 1, failed: 0 } });
    expect(await saved("Image")).toEqual([]);
    expect(await saved("Video")).toEqual([expect.stringMatching(/^50 off a clip.*\.mp4$/)]);
  });

  it("reads the data of a page its scripts draw, and fails on one with nothing", async () => {
    const queue = real();
    expect(await finished(queue, pageSpec(`${origin}/app`))).toMatchObject({ status: "done", counts: { saved: 1 } });
    expect(await finished(queue, pageSpec(`${origin}/empty`))).toMatchObject({ status: "failed", errorKind: "unsupported" });
  });

  it("lets a check for updates count what is new without downloading it", async () => {
    const budget = new RequestBudget(Date.now, () => 0);
    budgets.push(budget);
    const checker = new UpdateChecker({
      startProcess,
      budget,
      listAccounts: async () => [{ folder: "acct", layout: "byType" } as LibraryEntry],
      listRuns: async () => [runOf("2026-11-11T09-00-00_acct", pageSpec(`${origin}/gallery`), { status: "done" })],
      getSettings: async () => settingsOf({ mediaRoot: box.media, galleryDlPath: exe!, cookies: { browser: "none" } }),
      isActive: () => false,
      pauseAccount: async () => {},
      pageReader: async () => ({ extractors }),
    });
    checker.start();
    await checker.idle();
    expect(checker.snapshot()).toMatchObject({ results: [{ folder: "acct", state: "stale", newFiles: 8, more: false }] });
    expect(await saved("Image")).toEqual([]);
  });
});

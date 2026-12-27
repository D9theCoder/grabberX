import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { PAGE, PhoneWorld } from "@grabberx/shared/testing/phone-world";

const from = (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const galleryDl = [process.env.GALLERY_DL, from("build/phone-gallery-dl")].find((folder) => folder && existsSync(folder));
const python = galleryDl && ["python3", "python"].find((name) => spawnSync(name, ["-c", "import sys; sys.exit(sys.version_info < (3, 10))"]).status === 0);
const DAY = 24 * 3_600_000;
const clockLine = (days) => `[grabberX][info] This phone's clock is ${days * 86_400} seconds ahead`;

let engine;
let answers;
let lines = [];

/** The phone's own Python in place of the model's walker (`scripts/proofs/phone-walk.py`). */
async function walker({ site, argv, before, posts, pinned, photosFirst, fault, page, archive, broken, gone, now, siteNow, places, left, isStop, says, onPage, onSaved, onFacts }) {
  const ask = { site, argv, before, posts, pinned, photosFirst, fault, page, archive: [...archive], broken: [...broken], gone: [...gone], now, siteNow, places, left: Number.isFinite(left.count) ? left.count : null, isStop, says };
  engine.stdin.write(`${JSON.stringify(ask)}\n`);
  const said = JSON.parse((await answers.next()).value);
  for (const event of said.events) {
    if (event.facts) onFacts(event.facts);
    else onSaved(event.saved);
  }
  archive.clear();
  for (const entry of said.archive) archive.add(entry);
  for (let count = 0; count < said.pages; count++) onPage();
  if (said.left !== null) left.count = said.left;
  lines = said.lines;
  return said.code === -2 ? "stopped" : said.code;
}

const kinds = fc.array(fc.constantFrom("image", "image", "video"), { minLength: 1, maxLength: 3 });
const cut = fc.record({ after: fc.integer({ min: 0, max: 30 }), how: fc.constantFrom("failed", "stopped", "closed") });
const REFUSALS = ["refused", "errors", "bare", "failed first", "empty twice"];
const fault = fc.record({ at: fc.nat(4), how: fc.constantFrom(...REFUSALS, "empty", "empty", "partial") });
const act = fc.oneof(
  { weight: 4, arbitrary: fc.record({ do: fc.constant("post"), posts: fc.array(kinds, { minLength: 1, maxLength: 14 }) }) },
  { weight: 5, arbitrary: fc.record({ do: fc.constant("update"), cut: fc.option(cut, { nil: undefined }) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("download"), media: fc.constantFrom("all", "all", "images", "videos"), stop: fc.boolean(), cut: fc.option(cut, { nil: undefined }) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("break"), files: fc.array(fc.nat(30), { minLength: 1, maxLength: 4 }) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("refuse"), fault }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("break all") }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("lose"), at: fc.nat(20) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("mend") }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("pin"), at: fc.nat(20) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("remove post"), at: fc.nat(20) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("post ahead"), days: fc.integer({ min: 1, max: 400 }) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("trim"), posts: fc.integer({ min: 1, max: 8 }), always: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("clock"), days: fc.constantFrom(-400, -30, 0, 5, 30) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("places"), are: fc.constantFrom("good", "nothing", "top", "below") }) },
);

/** Those nobody wrote down as missing. grabberX's own reader of TikTok's list notes them in the archive (ADR-51). */
function unknown(world, files) {
  const noted = [...world.archive].flatMap((entry) => /^tiktokmissed_(\d+)_/.exec(entry)?.[1] ?? []);
  return files.filter((file) => !noted.some((post) => file.startsWith(`tiktok${post}_`)));
}

async function play(world, acts) {
  const check = (job) => {
    expect(unknown(world, world.lies()), "files the phone takes for downloaded").toEqual([]);
    if (job?.status === "done") expect(unknown(world, world.missing(job.spec.media, world.archive, world.postsOf(job))).filter((file) => !world.doubted().has(file)), "files missing after an update that ended well").toEqual([]);
  };
  const last = (at) => world.posts[at]?.files.slice(-1) ?? [];
  for (const step of acts) {
    if (step.do === "post") for (const files of step.posts) world.post(files);
    else if (step.do === "update") check(await world.update(step.cut));
    else if (step.do === "download" && world.jobs[0]?.status !== "queued") {
      check(await world.run(world.queue(world.spec(step.media, step.stop ? { abortAfterSkipped: 20 } : {}), false), step.cut));
    } else if (step.do === "break") for (const at of step.files) for (const { entry } of last(at)) world.broken.add(entry);
    else if (step.do === "refuse") world.fault = step.fault;
    else if (step.do === "break all") for (const { files } of world.posts) for (const { entry } of files) world.broken.add(entry);
    else if (step.do === "lose") for (const { entry } of last(step.at)) world.gone.add(entry);
    else if (step.do === "mend") {
      world.broken.clear();
      world.fault = undefined;
    }
    // Not while a cut-off run waits: such a post can be missed (ADR-52, "Known and accepted").
    else if (step.do === "pin" && world.jobs[0]?.status !== "queued") world.pinned = world.site === "instagram" ? world.posts[step.at]?.id : undefined;
    else if (step.do === "post ahead") world.post(["image"], 60, step.days);
    else if (step.do === "trim") world.trim(step.posts, step.always);
    else if (step.do === "clock") world.setClock(step.days);
    else if (step.do === "remove post") world.posts.splice(step.at, 1);
    else if (step.do === "places") world.places = step.are;
  }
}

/** Nothing fails any more, so a few updates later everything is here. */
async function settle(world) {
  world.broken.clear();
  world.fault = undefined;
  world.places = "good";
  if (world.jobs[0]?.status === "queued") await world.update();
  let job = await world.update();
  if (!job) return;
  const left = () => world.missing(job.spec.media).filter((file) => world.site !== "tiktok" || !world.gone.has(file));
  for (let more = 0; more < 16 && (job.status !== "done" || left().length > 0 || world.isDoubted()); more++) {
    world.now += 8 * DAY;
    job = await world.update();
  }
  expect(job.status, lines.join("\n")).toBe("done");
  expect(unknown(world, world.lies()).filter((file) => left().includes(file))).toEqual([]);
  expect(left()).toEqual([]);
}

// CI fetches gallery-dl for it (docs/INVARIANTS.md).
describe.skipIf(!python)("the phone's own downloader", () => {
  beforeAll(() => {
    engine = spawn(python, [from("scripts/proofs/phone-walk.py"), galleryDl], { stdio: ["pipe", "pipe", "inherit"] });
    answers = createInterface({ input: engine.stdout })[Symbol.asyncIterator]();
  });
  afterAll(() => engine?.kill());

  it("believes nothing of a gallery-dl that lists X's photos before its videos, and gets the videos with the next one", async () => {
    const world = new PhoneWorld("x", walker);
    for (let count = 0; count < 8; count++) world.post([count % 2 ? "video" : "image"]);
    expect((await world.run(world.queue(world.spec(), false))).status).toBe("done");
    for (const files of [["video"], ["image"], ["video"]]) world.post(files);
    world.photosFirst = true;
    expect((await world.update()).status).toBe("failed");
    expect(world.missing("images")).toEqual([]);
    expect(world.missing("videos")).toHaveLength(2);
    expect(world.lies()).toEqual([]);
    world.photosFirst = false;
    expect((await world.update()).status, lines.join("\n")).toBe("done");
    expect(world.missing("all")).toEqual([]);
  });

  it.each([0, 30, -30])("isn't stopped by a Bluesky post that is dated ahead, with a phone's clock that is %i days ahead", async (days) => {
    const world = new PhoneWorld("bluesky", walker);
    world.setClock(days);
    for (let count = 0; count < 3; count++) world.post(["image"]);
    world.post(["image"], 60, 20);
    expect((await world.run(world.queue(world.spec(), false))).status, lines.join("\n")).toBe("done");
    expect(lines).toContain(clockLine(days));
    for (let update = 0; update < 8; update++) {
      world.post(["image"]);
      expect((await world.update()).status, lines.join("\n")).toBe("done");
      expect(world.missing("all")).toEqual([]);
      expect(world.lies()).toEqual([]);
    }
  });

  it.each([30, -30, -400])("gets the newest TikTok posts with a phone's clock that is %i days ahead", async (days) => {
    const world = new PhoneWorld("tiktok", walker);
    world.setClock(days);
    for (let count = 0; count < 3; count++) world.post(["image"]);
    expect((await world.run(world.queue(world.spec(), false))).status, lines.join("\n")).toBe("done");
    expect(world.missing("all")).toEqual([]);
    world.post(["video"]);
    expect((await world.update()).status, lines.join("\n")).toBe("done");
    expect(world.missing("all")).toEqual([]);
  });

  it("doesn't lose a failed file of a Bluesky post whose date is later than those of the posts above it", async () => {
    for (const how of ["broken", "gone"]) {
      const world = new PhoneWorld("bluesky", walker);
      // Its day has come by the time of the download.
      world.post(["image"], 60, 3);
      const [{ entry }] = world.posts[0].files;
      for (let count = 0; count < 2; count++) world.post(["image"]);
      world[how].add(entry);
      expect((await world.run(world.queue(world.spec(), false))).status, lines.join("\n")).toBe("failed");
      const noted = [...world.walks.values()].flatMap(({ walk }) => walk.facts.flatMap((facts) => facts?.missed ?? []));
      expect(noted.map(({ at }) => at), lines.join("\n")).toEqual([world.posts[1].point]);
      world[how].clear();
      world.now += 2 * DAY;
      await world.update();
      expect(world.missing("all"), lines.join("\n")).toEqual([]);
      expect(world.lies()).toEqual([]);
    }
  });

  it.each(["x", "instagram", "bluesky", "reddit", "fapello"])("settles on %s while the account lets go of its oldest post every day", async (site) => {
    const world = new PhoneWorld(site, walker);
    for (let count = 0; count < 6 * PAGE; count++) world.post(["image"]);
    await world.run(world.queue(world.spec(), false));
    // All that was here before is gone, so the list ends above it.
    world.posts = [];
    for (let count = 0; count < 3 * PAGE; count++) world.post(["image"]);
    world.trim(1, true);
    const ends = [];
    for (let update = 0; update < 5; update++) {
      world.now += DAY;
      world.pages = 0;
      ends.push((await world.update()).status);
    }
    expect(ends.slice(2), lines.join("\n")).toEqual(["done", "done", "done"]);
    expect(world.pages).toBe(1);
    expect(world.missing("all")).toEqual([]);
  });

  it("doesn't fail for good when X's last page has only posts that are gone", async () => {
    const world = new PhoneWorld("x", walker);
    for (let count = 0; count < PAGE + 1; count++) world.post(["image"]);
    world.fault = { at: 1, how: "gone" };
    const ends = [(await world.run(world.queue(world.spec(), false))).status];
    for (let update = 0; update < 3; update++) {
      world.now += DAY;
      ends.push((await world.update()).status);
    }
    expect(ends, lines.join("\n")).toEqual(["done", "done", "done", "done"]);
    expect(world.isDoubted()).toBe(false);
  });

  it("writes down how far the phone's clock is off when a download is stopped or the app closed, and anew when it goes on", async () => {
    const world = new PhoneWorld("x", walker);
    for (let count = 0; count < 2 * PAGE; count++) world.post(["image"]);
    const clocks = () => lines.filter((line) => line.includes("This phone's clock"));
    world.setClock(-30);
    expect((await world.run(world.queue(world.spec(), false), { after: 4, how: "stopped" })).status).toBe("stopped");
    expect([...new Set(clocks())]).toEqual([clockLine(-30)]);
    const job = await world.run(world.queue(world.spec(), false), { after: 4, how: "closed" });
    expect(job.status).toBe("queued");
    expect(clocks()[0]).toBe(clockLine(-30));
    world.setClock(0);
    expect((await world.update()).status).toBe("done");
    expect(clocks()).toEqual([clockLine(0)]);
    // The PC is sent only the end of a log, so each part of a download says it again as it ends.
    world.setClock(-30);
    world.post(["image"]);
    expect((await world.update({ after: 0, how: "failed" })).status).toBe("failed");
    for (let count = 0; count < 2; count++) world.post(["image"]);
    expect((await world.update()).status).toBe("done");
    expect(lines.findLast((line) => line.startsWith("[grabberX][info]"))).toBe(clockLine(-30));
  });

  // The site's page for the post can't be read, or says that it isn't for this visitor.
  it.each([["can't be read", 1], ["answers with an error", 3]])("gives up a TikTok post whose page %s after ten tries, and reads nothing twice for it", async (_what, at) => {
    const world = new PhoneWorld("tiktok", walker);
    for (let count = 0; count < 5; count++) world.post(["video"]);
    const { files } = world.posts.find(({ id }) => id === String(at));
    world.broken.add(files[0].entry);
    expect((await world.run(world.queue(world.spec(), false))).status).toBe("failed");
    expect(world.missing("all")).toEqual([files[0].entry]);
    const ends = [];
    for (let update = 0; update < 11; update++) {
      world.now += 8 * DAY;
      world.pages = 0;
      ends.push((await world.update()).status);
      expect(world.jobs[0].walk.orders[0].stop, lines.join("\n")).toBe(world.posts[0].point);
    }
    expect(ends).toEqual([...Array(10).fill("failed"), "done"]);
  });

  it("gives up a TikTok post that was removed on the third day", async () => {
    const world = new PhoneWorld("tiktok", walker);
    for (let count = 0; count < 5; count++) world.post(["video"]);
    world.broken.add(world.posts[3].files[0].entry);
    await world.run(world.queue(world.spec(), false));
    world.posts.splice(3, 1);
    const ends = [];
    for (let update = 0; update < 4; update++) {
      world.now += 4 * DAY;
      ends.push((await world.update()).status);
    }
    expect(ends).toEqual(["failed", "failed", "failed", "done"]);
  });

  it.each(["The list reached its stop", "Every post was looked at"].map((line) => `[grabberX][info] ${line}`))("takes the word of grabberX's own reader that it is done (%s)", async (said) => {
    const world = new PhoneWorld("tiktok", (request) => walker({ ...request, posts: world.unlisted ? request.posts.slice(0, 1) : request.posts, says: world.says }));
    for (let count = 0; count < 3; count++) world.post(["video"]);
    await world.run(world.queue(world.spec(), false));
    world.post(["video"]);
    world.unlisted = true;
    world.says = "";
    expect((await world.update()).status).toBe("failed");
    world.says = said;
    expect((await world.update()).status, lines.join("\n")).toBe("done");
    expect((await world.update()).walk.orders[0].stop).toBe(world.posts[0].point);
  });

  it("doesn't take a list for finished that grabberX's own reader doesn't call so, although the download ended well", async () => {
    const world = new PhoneWorld("tiktok", (request) => walker({ ...request, posts: request.posts.slice(0, world.listed), says: world.says }));
    for (let count = 0; count < 6; count++) world.post(["video"]);
    world.says = "";
    world.listed = 3;
    expect((await world.run(world.queue(world.spec(), false))).status, lines.join("\n")).toBe("done");
    expect(world.lies()).toEqual([]);
    world.listed = undefined;
    world.says = "[grabberX][info] Every post was looked at";
    world.now += DAY;
    const job = await world.update();
    expect(job.steps.some((argv) => argv.includes("-T"))).toBe(false);
    expect(job.status, lines.join("\n")).toBe("done");
    expect(world.missing("all")).toEqual([]);
    expect(world.isDoubted()).toBe(false);
  });

  const sites = ["x", "instagram", "tiktok", "bluesky", "reddit", "fapello"];
  for (const site of process.env.PHONE_SITE ? [process.env.PHONE_SITE] : sites) {
    holds(`leaves nothing behind on ${site}, whatever failed, stopped or closed the app`, [fc.array(kinds, { maxLength: 12 }), fc.array(act, { minLength: 2, maxLength: 9 })], async (first, acts) => {
      const world = new PhoneWorld(site, walker);
      for (const files of first) world.post(files);
      await play(world, acts);
      await settle(world);
    }, { runs: 10, timeout: 120_000 });

    for (const how of site === "x" ? [...REFUSALS, "partial"] : REFUSALS) {
      it(`doesn't take a page of ${site} for the end of the list when it is answered wrongly (${how})`, async () => {
        const world = new PhoneWorld(site, walker);
        for (let count = 0; count < 5 * PAGE; count++) world.post(["image"]);
        world.fault = { at: 2, how };
        const first = await world.run(world.queue(world.spec(), false));
        expect(world.lies(), lines.join("\n")).toEqual([]);
        expect(first.status, lines.join("\n")).toBe(how === "empty twice" ? "done" : "failed");
        expect(world.missing("all").length === 0).toBe(how === "empty twice");
        world.fault = undefined;
        expect((await world.update()).status, lines.join("\n")).toBe("done");
        expect(world.missing("all")).toEqual([]);
      });

      it(`doesn't believe the first page of ${site} either (${how})`, async () => {
        const world = new PhoneWorld(site, walker);
        for (let count = 0; count < 2 * PAGE; count++) world.post(["image"]);
        world.fault = { at: 0, how };
        expect((await world.run(world.queue(world.spec(), false))).status, lines.join("\n")).toBe(how === "empty twice" ? "done" : "failed");
        expect(world.lies()).toEqual([]);
        world.fault = undefined;
        await world.update();
        expect(world.missing("all")).toEqual([]);
      });
    }

    it(`believes an account of ${site} that has no posts`, async () => {
      const world = new PhoneWorld(site, walker);
      expect((await world.run(world.queue(world.spec(), false))).status, lines.join("\n")).toBe("done");
      world.post(["image"]);
      expect((await world.update())?.status, lines.join("\n")).toBe("done");
      expect(world.missing("all")).toEqual([]);
    });

    it(`reads one page of ${site} when nothing is new`, async () => {
      const world = new PhoneWorld(site, walker);
      for (let count = 0; count < 5 * PAGE; count++) world.post(["image"]);
      expect((await world.run(world.queue(world.spec(), false))).status, lines.join("\n")).toBe("done");
      expect(world.missing("all")).toEqual([]);
      // What may have been the end is looked at twice more.
      for (let looks = 0; world.isDoubted() && looks < 2; looks++) {
        world.now += DAY;
        world.pages = 0;
        expect((await world.update()).status, lines.join("\n")).toBe("done");
        expect(world.pages).toBeLessThanOrEqual(1 + 4);
      }
      expect(world.isDoubted()).toBe(false);
      world.pages = 0;
      world.post(["video"]);
      expect((await world.update()).status, lines.join("\n")).toBe("done");
      expect(world.missing("all")).toEqual([]);
      // gallery-dl reads TikTok's whole list before the first post.
      expect(world.pages).toBeLessThanOrEqual(site === "tiktok" ? 6 : 1);
    });
  }
});

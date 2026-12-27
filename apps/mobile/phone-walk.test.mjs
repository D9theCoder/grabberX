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

let engine;
let answers;
let lines = [];

/** The phone's own Python in place of the model's walker (`scripts/proofs/phone-walk.py`). */
async function walker({ site, argv, before, posts, pinned, photosFirst, page, archive, broken, gone, now, places, left, isStop, onPage, onSaved, onFacts }) {
  const ask = { site, argv, before, posts, pinned, photosFirst, page, archive: [...archive], broken: [...broken], gone: [...gone], now, places, left: Number.isFinite(left.count) ? left.count : null, isStop };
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
const act = fc.oneof(
  { weight: 4, arbitrary: fc.record({ do: fc.constant("post"), posts: fc.array(kinds, { minLength: 1, maxLength: 14 }) }) },
  { weight: 5, arbitrary: fc.record({ do: fc.constant("update"), cut: fc.option(cut, { nil: undefined }) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("download"), media: fc.constantFrom("all", "all", "images", "videos"), stop: fc.boolean(), cut: fc.option(cut, { nil: undefined }) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("break"), files: fc.array(fc.nat(30), { minLength: 1, maxLength: 4 }) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("break all") }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("lose"), at: fc.nat(20) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("mend") }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("pin"), at: fc.nat(20) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("remove post"), at: fc.nat(20) }) },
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
    if (job?.status === "done") expect(unknown(world, world.missing(job.spec.media, world.archive, world.postsOf(job))), "files missing after an update that ended well").toEqual([]);
  };
  const last = (at) => world.posts[at]?.files.slice(-1) ?? [];
  for (const step of acts) {
    if (step.do === "post") for (const files of step.posts) world.post(files);
    else if (step.do === "update") check(await world.update(step.cut));
    else if (step.do === "download" && world.jobs[0]?.status !== "queued") {
      check(await world.run(world.queue(world.spec(step.media, step.stop ? { abortAfterSkipped: 20 } : {}), false), step.cut));
    } else if (step.do === "break") for (const at of step.files) for (const { entry } of last(at)) world.broken.add(entry);
    else if (step.do === "break all") for (const { files } of world.posts) for (const { entry } of files) world.broken.add(entry);
    else if (step.do === "lose") for (const { entry } of last(step.at)) world.gone.add(entry);
    else if (step.do === "mend") world.broken.clear();
    else if (step.do === "pin") world.pinned = world.site === "instagram" ? world.posts[step.at]?.id : undefined;
    else if (step.do === "remove post") world.posts.splice(step.at, 1);
    else if (step.do === "places") world.places = step.are;
  }
}

/** Nothing fails any more, so a few updates later everything is here. */
async function settle(world) {
  world.broken.clear();
  world.places = "good";
  if (world.jobs[0]?.status === "queued") await world.update();
  let job = await world.update();
  if (!job) return;
  const left = () => world.missing(job.spec.media).filter((file) => world.site !== "tiktok" || !world.gone.has(file));
  for (let more = 0; more < 12 && (job.status !== "done" || left().length > 0); more++) {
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

  const sites = ["x", "instagram", "tiktok", "bluesky", "reddit"];
  for (const site of process.env.PHONE_SITE ? [process.env.PHONE_SITE] : sites) {
    holds(`leaves nothing behind on ${site}, whatever failed, stopped or closed the app`, [fc.array(kinds, { maxLength: 12 }), fc.array(act, { minLength: 2, maxLength: 9 })], async (first, acts) => {
      const world = new PhoneWorld(site, walker);
      for (const files of first) world.post(files);
      await play(world, acts);
      await settle(world);
    }, { runs: 10, timeout: 120_000 });

    it(`reads one page of ${site} when nothing is new`, async () => {
      const world = new PhoneWorld(site, walker);
      for (let count = 0; count < 5 * PAGE; count++) world.post(["image"]);
      expect((await world.run(world.queue(world.spec(), false))).status, lines.join("\n")).toBe("done");
      expect(world.missing("all")).toEqual([]);
      world.pages = 0;
      world.post(["video"]);
      expect((await world.update()).status, lines.join("\n")).toBe("done");
      expect(world.missing("all")).toEqual([]);
      // gallery-dl reads TikTok's whole list before the first post.
      expect(world.pages).toBeLessThanOrEqual(site === "tiktok" ? 6 : 1);
    });
  }
});

import { describe, expect, it } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { PAGE, PhoneWorld } from "@grabberx/shared/testing/phone-world";
import type { FileKind, WorldJob, WorldSite } from "@grabberx/shared/testing/phone-world";
import { walker } from "@grabberx/shared/testing/phone-walker";
import { buildCommand } from "@grabberx/shared/lib/command";
import { newestOfPhoneRun } from "@grabberx/shared/lib/phone-downloads";
import { RETRIES } from "@grabberx/shared/lib/phone-walk";
import type { Media, Run } from "@grabberx/shared/lib/spec";
import { archiveTipFromEntries, tipForSpec } from "@grabberx/shared/lib/twitter-id";
import { buildUpdateSpec } from "@/lib/update-spec";
import { runOf, settingsOf } from "@/test/kit";

/**
 * What the phone's updates must never do: say that all is well while a photo or video is missing, on the phone or, after a
 * sync, on the PC (ADR-52). `phone-world.ts` has the account; here is a PC beside it, with its real rule for updates.
 */
class Pc {
  archive = new Set<string>();
  runs: Run[] = [];
  told = new Set<string>();

  constructor(readonly world: PhoneWorld) {}

  private note(spec: Run["spec"], status: Run["status"], saved: number, skipped: number, startedAt: number, phoneEndedAt?: number) {
    const tip = status === "done" ? tipForSpec(spec, archiveTipFromEntries(this.archive)) : undefined;
    const newest = phoneEndedAt ? newestOfPhoneRun(spec, tip, new Date(startedAt).toISOString()) : tip;
    this.runs.unshift(runOf(`${new Date(startedAt).toISOString().slice(0, 19).replace(/:/g, "-")}_${this.runs.length}`, spec, { status, ...(phoneEndedAt ? { phone: true, endedAt: new Date(phoneEndedAt).toISOString() } : {}), counts: { saved, skipped, failed: 0 }, startedAt: new Date(startedAt).toISOString(), ...(newest ? { newestPostId: newest } : {}) }));
  }

  private plan() {
    const { world } = this;
    const { site, account } = world.spec();
    const source = { site, account };
    const built = buildUpdateSpec(world.account, { folder: world.account, layout: "byType" }, this.runs, settingsOf({ defaultMedia: "all" }), { archiveTip: archiveTipFromEntries(this.archive), from: { sites: [site], source, guessed: false } });
    return built.ok ? built.data.spec : null;
  }

  /** The phone hands over what it has, and learns what the PC has and how it would go on. */
  sync(): void {
    const { world } = this;
    for (const job of [...world.jobs].reverse()) {
      if (job.synced || job.status === "queued") continue;
      for (const entry of job.files) this.archive.add(entry);
      this.note(job.spec, job.status, job.saved, job.skipped, job.startedAt - (job.clocks[0] ?? 0), job.endedAt - (job.clocks.at(-1) ?? 0));
      job.synced = true;
    }
    if (this.archive.size === 0) return;
    world.plan = this.plan();
    for (const entry of this.archive) world.archive.add(entry);
  }

  async update(after = Infinity): Promise<Run | undefined> {
    const { world } = this;
    const spec = this.plan();
    if (!spec) return;
    world.now += 3_600_000;
    let [saved, skipped] = [0, 0];
    let status: Run["status"] = "done";
    for (const { argv } of buildCommand(spec, settingsOf())) {
      const code = await walker({ site: world.site, argv, before: null, posts: world.posts, page: PAGE, archive: this.archive, broken: world.broken, gone: world.gone, now: world.now, siteNow: world.now, places: "good", left: { count: after }, isStop: false, onPage: () => {}, onSaved: () => void saved++, onSkipped: () => void skipped++, onFacts: () => {} });
      if (code !== 0) {
        status = "failed";
        break;
      }
    }
    this.note(spec, status, saved, skipped, world.now);
    return this.runs[0];
  }
}

const kinds = fc.array(fc.constantFrom<FileKind>("image", "image", "video"), { minLength: 1, maxLength: 3 });
const cut = fc.record({ after: fc.integer({ min: 0, max: 45 }), how: fc.constantFrom("failed" as const, "stopped" as const, "closed" as const) });
const media = fc.constantFrom<Media>("all", "all", "images", "videos");
const act = fc.oneof(
  { weight: 4, arbitrary: fc.record({ do: fc.constant("post" as const), posts: fc.oneof(fc.array(kinds, { minLength: 1, maxLength: 4 }), fc.array(kinds, { minLength: 1, maxLength: 40 })) }) },
  { weight: 6, arbitrary: fc.record({ do: fc.constant("update" as const), cut: fc.option(cut, { nil: undefined }) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("download" as const), media, stop: fc.boolean(), range: fc.constantFrom(undefined, undefined, 3), cut: fc.option(cut, { nil: undefined }) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("again" as const), pick: fc.nat(4) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("one post" as const), at: fc.nat(6) }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant("break" as const), files: fc.array(fc.nat(60), { minLength: 1, maxLength: 4 }) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("break all" as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("lose" as const), files: fc.array(fc.nat(60), { minLength: 1, maxLength: 2 }) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("mend" as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("pin" as const), at: fc.nat(20) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("remove post" as const), at: fc.nat(30) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("places" as const), are: fc.constantFrom("good" as const, "nothing" as const, "top" as const, "below" as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("post ahead" as const), days: fc.integer({ min: 1, max: 400 }) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("trim" as const), posts: fc.integer({ min: 1, max: 12 }), always: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("clock" as const), days: fc.constantFrom(-400, -30, 0, 5, 30) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("end early" as const), at: fc.nat(6) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("clear history" as const) }) },
);
const pcAct = fc.oneof({ weight: 4, arbitrary: act }, { weight: 2, arbitrary: fc.record({ do: fc.constant("sync" as const) }) }, { weight: 1, arbitrary: fc.record({ do: fc.constant("PC update" as const), after: fc.option(fc.nat(30), { nil: undefined }) }) });
type Act = typeof pcAct extends fc.Arbitrary<infer T> ? T : never;

async function play(world: PhoneWorld, acts: readonly Act[], pc?: Pc): Promise<void> {
  const check = (job: WorldJob | null, isWhole = true) => {
    expect(world.lies(), "files the phone takes for downloaded").toEqual([]);
    if (isWhole && job?.status === "done" && job.spec.advanced.range === undefined) expect(world.missing(job.spec.media, world.archive, world.postsOf(job)).filter((file) => !world.doubted().has(file)), "files missing after an update that ended well").toEqual([]);
  };
  const isBusy = () => world.jobs[0]?.status === "queued";
  for (const step of acts) {
    if (step.do === "post") for (const files of step.posts) world.post(files);
    else if (step.do === "update") {
      check(await world.update(step.cut));
    } else if (step.do === "download" && !isBusy()) {
      const job = world.queue(world.spec(step.media, { ...(step.stop ? { abortAfterSkipped: 20 } : {}), ...(step.range ? { range: step.range } : {}) }), false);
      await world.run(job, step.cut);
      check(job);
    } else if (step.do === "again" && !isBusy() && world.jobs[step.pick]) {
      check(await world.run(world.queue(world.jobs[step.pick]!.spec, false)), false);
    } else if (step.do === "one post" && !isBusy() && world.posts[step.at] && world.site === "x") {
      await world.run(world.queue(world.spec("all", {}, { postId: world.posts[step.at]!.point }), false));
      check(null);
    } else if (step.do === "break") for (const at of step.files) for (const file of world.posts[at]?.files.slice(-1) ?? []) world.broken.add(file.entry);
    else if (step.do === "break all") for (const { files } of world.posts) for (const { entry } of files) world.broken.add(entry);
    else if (step.do === "lose") for (const at of step.files) for (const file of world.posts[at]?.files.slice(-1) ?? []) world.gone.add(file.entry);
    else if (step.do === "post ahead") world.post(["image"], 60, step.days);
    else if (step.do === "trim") world.trim(step.posts, step.always);
    else if (step.do === "clock") world.setClock(step.days);
    else if (step.do === "end early") world.fault = { at: step.at, how: "empty" };
    else if (step.do === "mend") {
      world.broken.clear();
      world.fault = undefined;
    }
    // Not while a cut-off run waits: such a post can be missed (ADR-52, "Known and accepted").
    else if (step.do === "pin" && !isBusy()) world.pinned = world.site === "instagram" ? world.posts[step.at]?.id : undefined;
    else if (step.do === "remove post") world.posts.splice(step.at, 1);
    else if (step.do === "places") world.places = step.are;
    else if (step.do === "clear history") world.jobs = world.jobs.filter((job) => job.status === "queued" || (pc && !job.synced));
    else if (step.do === "sync" && pc) {
      pc.sync();
      check(null);
    } else if (step.do === "PC update" && pc) {
      const run = await pc.update(step.after);
      if (run?.status === "done") expect(world.missing(run.spec.media, pc.archive).filter((file) => !world.doubted().has(file) && !world.onTheWay().has(file)), "files missing on the PC after its update ended well").toEqual([]);
    }
  }
}

/** Nothing fails any more: a few updates later everything is here, and the next reads the newest page or two. */
async function settle(world: PhoneWorld): Promise<void> {
  world.broken.clear();
  world.fault = undefined;
  world.places = "good";
  // One the closed app left in line goes on first.
  if (world.jobs[0]?.status === "queued") await world.update();
  let job = await world.update();
  if (!job) return;
  for (let more = 0; more < 30 && (job!.status !== "done" || world.isDoubted()); more++) {
    // A post that failed a few times is left alone for a while.
    world.now += 8 * DAY;
    job = await world.update();
  }
  expect(job!.status).toBe("done");
  expect(world.lies()).toEqual([]);
  expect(world.missing(job!.spec.media)).toEqual([]);
}

const DAY = 24 * 3_600_000;
const site = fc.constantFrom<WorldSite>("x", "x", "instagram", "tiktok", "bluesky", "reddit");
describe("updates on the phone", () => {
  holds("nothing is missing after one that ended well, whatever failed, stopped, closed the app or was forgotten before it", [site, fc.array(act, { minLength: 2, maxLength: 14 })], async (where, acts) => {
    const world = new PhoneWorld(where, walker);
    await play(world, acts);
    await settle(world);
  }, { runs: 1500, timeout: 60_000 });

  holds("also beside a PC that updates the account too, on both", [site, fc.array(pcAct, { minLength: 2, maxLength: 16 })], async (where, acts) => {
    const world = new PhoneWorld(where, walker);
    const pc = new Pc(world);
    await play(world, acts, pc);
    await settle(world);
    pc.sync();
    const run = await pc.update();
    if (run?.status === "done") expect(world.missing(run.spec.media, pc.archive)).toEqual([]);
  }, { runs: 1500, timeout: 60_000 });

  holds("the next one reads only what is new, however few videos there are and however the last one ended", [site, fc.array(act, { minLength: 1, maxLength: 10 }), fc.array(kinds, { maxLength: 12 })], async (where, acts, news) => {
    const world = new PhoneWorld(where, walker);
    for (let count = 0; count < 60; count++) world.post(["image"]);
    await play(world, acts);
    await settle(world);
    if (world.jobs.length === 0) return;
    for (const files of news) world.post(files);
    world.pages = 0;
    await world.update();
    expect(world.pages).toBeLessThanOrEqual(Math.ceil((news.length + 2) / PAGE) + 1);
  }, { runs: 500, timeout: 60_000 });
});

it("a phone's download that was stopped leaves its gap on the PC, however wrong the phone's clock is", async () => {
  for (const days of [-400, 0, 400]) {
    const world = new PhoneWorld("x", walker);
    const pc = new Pc(world);
    for (let count = 0; count < 5; count++) world.post(["image"]);
    await world.run(world.queue(world.spec(), false));
    pc.sync();
    expect((await pc.update())!.status).toBe("done");
    for (let count = 0; count < 12; count++) world.post(["image"]);
    world.setClock(days);
    expect((await world.update({ after: 4, how: "stopped" }))!.status).toBe("stopped");
    pc.sync();
    expect((await pc.update())!.status).toBe("done");
    expect(world.missing("all", pc.archive), `${days} days`).toEqual([]);
  }
});

/** A page of the list comes back empty, as at its end. */
describe("a site that gives up early", () => {
  const SITES: WorldSite[] = ["x", "instagram", "tiktok", "bluesky", "reddit"];

  it.each(SITES)("the end of %s's list isn't believed at first, so a first download that lost its end gets it later", async (where) => {
    const world = new PhoneWorld(where, walker);
    for (let count = 0; count < 5 * PAGE; count++) world.post(["image"]);
    world.fault = { at: 2, how: "empty" };
    await world.run(world.queue(world.spec(), false));
    expect(world.missing("all")).toHaveLength(3 * PAGE);
    expect(world.lies()).toEqual([]);
    world.fault = undefined;
    world.now += DAY;
    expect((await world.update())!.status).toBe("done");
    expect(world.missing("all")).toEqual([]);
  });

  it.each(SITES)("an update of %s whose list ends above what is here fails, also twice on a day, and the PC keeps its gap", async (where) => {
    const world = new PhoneWorld(where, walker);
    const pc = new Pc(world);
    for (let count = 0; count < 3 * PAGE; count++) world.post(["image"]);
    await world.run(world.queue(world.spec(), false));
    pc.sync();
    for (let count = 0; count < 2 * PAGE + 2; count++) world.post(["image"]);
    world.fault = { at: 1, how: "empty" };
    expect((await world.update())!.status).toBe("failed");
    expect((await world.update())!.status).toBe("failed");
    expect(world.missing("all")).toHaveLength(PAGE + 2);
    expect(world.lies()).toEqual([]);
    pc.sync();
    expect((await pc.update())!.status).toBe("done");
    expect(world.missing("all", pc.archive)).toEqual([]);
    world.fault = undefined;
    expect((await world.update())!.status).toBe("done");
    expect(world.missing("all")).toEqual([]);
  });

  it("an account whose older posts were removed is believed on the third day", async () => {
    const world = new PhoneWorld("x", walker);
    for (let count = 0; count < 2 * PAGE; count++) world.post(["image"]);
    await world.run(world.queue(world.spec(), false));
    world.posts = [];
    world.post(["image"]);
    const ends = [];
    for (let day = 0; day < 4; day++) {
      ends.push((await world.update())!.status);
      world.now += DAY;
    }
    expect(ends).toEqual(["failed", "failed", "done", "done"]);
  });
});

/** The end of a list is looked at again on later days. */
async function sure(world: PhoneWorld): Promise<void> {
  while (world.isDoubted()) {
    world.now += DAY;
    await world.update();
  }
}

describe("what an update costs", () => {
  const start = async (where: WorldSite, posts = 100) => {
    const world = new PhoneWorld(where, walker);
    for (let count = 0; count < posts; count++) world.post(["image"]);
    await world.run(world.queue(world.spec(), false));
    await sure(world);
    world.pages = 0;
    return world;
  };

  it.each<WorldSite>(["x", "instagram"])("one that was cut off on %s goes on where it ended, and not from the top", async (where) => {
    const world = new PhoneWorld(where, walker);
    for (let count = 0; count < 100; count++) world.post(["image"]);
    await world.run(world.queue(world.spec(), false), { after: 72, how: "failed" });
    expect(world.jobs[0]!.status).toBe("failed");
    const read = world.pages;
    world.post(["image"]);
    world.pages = 0;
    expect((await world.update())!.status).toBe("done");
    // The newest page, the page before the cut once more to know the place, and what is left.
    expect(world.pages).toBeLessThanOrEqual(1 + 2 + (100 / PAGE - read) + 1);
    expect(world.missing("all")).toEqual([]);
  });

  it("one file that never comes costs one request in each update, and not the way down to it", async () => {
    const world = await start("x");
    world.post(["video"]);
    world.broken.add(world.posts[0]!.files[0]!.entry);
    for (let update = 0; update < 4; update++) {
      for (let count = 0; count < 3 * PAGE; count++) world.post(["image"]);
      world.pages = 0;
      expect((await world.update())!.status).toBe("failed");
      expect(world.pages).toBeLessThanOrEqual(4);
    }
    world.broken.clear();
    world.pages = 0;
    world.now += 8 * DAY;
    expect((await world.update())!.status).toBe("done");
    expect(world.pages).toBe(1);
    expect(world.missing("all")).toEqual([]);
  });

  it("asks for a few of many posts again, and for the others next time", async () => {
    const world = await start("x", 10);
    for (let count = 0; count < 2 * RETRIES + 5; count++) {
      world.post(["image"]);
      world.post(["video"]);
      world.broken.add(world.posts[0]!.files[0]!.entry);
    }
    await world.update();
    world.broken.clear();
    const ends = [];
    for (let update = 0; update < 3; update++) {
      const job = await world.update();
      expect(job!.steps.length).toBeLessThanOrEqual(1 + RETRIES);
      ends.push(job!.status);
    }
    expect(ends).toEqual(["failed", "failed", "done"]);
    expect(world.missing("all")).toEqual([]);
  });

  it("a post that is gone from the site is asked for on three days, and then no more", async () => {
    const world = await start("instagram", 10);
    world.post(["video"]);
    world.broken.add(world.posts[0]!.files[0]!.entry);
    await world.update();
    world.posts.shift();
    const ends = [];
    for (let update = 0; update < 5; update++) {
      ends.push((await world.update())!.status);
      // Twice on one day says no more than once.
      if (update > 0) world.now += 4 * DAY;
    }
    expect(ends).toEqual(["failed", "failed", "failed", "failed", "done"]);
  });

  it("a post whose file never comes is asked for less and less often, and after ten tries no more", async () => {
    const world = await start("x", 10);
    world.post(["video"]);
    world.broken.add(world.posts[0]!.files[0]!.entry);
    await world.update();
    const days = [];
    const began = world.now;
    for (let day = 0; day < 60; day++) {
      world.now = began + day * DAY;
      const job = (await world.update())!;
      if (job.steps.length > 1) days.push(day);
      expect(job.status).toBe(days.length < 10 || days.at(-1) === day ? "failed" : "done");
    }
    expect(days).toEqual([0, 1, 2, 5, 12, 19, 26, 33, 40, 47]);
  });

  it("an account from before the phone kept this is not read to its end again", async () => {
    const world = await start("x");
    world.walks.clear();
    world.post(["video"]);
    await world.update();
    expect(world.pages).toBe(1);
    expect(world.missing("all")).toEqual([]);
  });
});

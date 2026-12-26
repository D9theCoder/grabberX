import { describe, expect, it } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import type { HistoryGap } from "@grabberx/shared/lib/gallery";
import { buildCommand } from "@grabberx/shared/lib/command";
import { DEFAULT_ADVANCED } from "@grabberx/shared/lib/spec";
import type { JobSpec, Media, Run, RunStatus, SiteId } from "@grabberx/shared/lib/spec";
import { archiveTipFromEntries, cutoffOf, cutoffSetting, tipForSpec } from "@grabberx/shared/lib/twitter-id";
import { gapToKeep } from "@/lib/stop-point";
import { buildUpdateSpec, runAgainSpec } from "@/lib/update-spec";
import { runOf, settingsOf } from "@/test/kit";

/**
 * A model of an account: a site's feed that grows, gallery-dl walking it newest first the way its flags say, the archive
 * it keeps, and the history grabberX reads. The updates in it are built by the real code. What must hold: once an update
 * ends well, nothing the account has is missing.
 */
const HOUR = 3_600_000;
const SITE = { x: BigInt("1288834974657"), instagram: BigInt("1314220021721") };
const SHIFT = { x: BigInt(22), instagram: BigInt(23) };
type ModelSite = "x" | "instagram" | "bluesky";

interface Post {
  by: string;
  id: bigint;
  at: number;
  files: ("image" | "video")[];
  reply?: boolean;
}

/** Of what the site lists, whether a run asks for it. A video is the only file over the size limit used here. */
const takes = ({ site, advanced }: JobSpec, post: Post, kind: "image" | "video") => !(advanced.filesizeMax && kind === "video") && !(site === "x" && post.reply && !advanced.replies);

class World {
  now = Date.UTC(2026, 0, 5, 12);
  posts: Post[] = [];
  archive = new Set<string>();
  /** Newest first, as the history is. */
  runs: Run[] = [];
  gap: HistoryGap | undefined;
  /** The gallery-dl of November 2026, which lists an X account's photos and then its videos, and whether grabberX knows. */
  photosFirst: "no" | "known" | "unknown" = "no";
  readonly account: string;
  /** Another account of the site, that may share the folder. */
  readonly second: string;

  constructor(
    readonly site: ModelSite,
    readonly media: Media,
  ) {
    [this.account, this.second] = site === "bluesky" ? ["alice.example", "bob.example"] : ["alice", "bob"];
  }

  post(files: Post["files"], by = this.account, reply = false): void {
    this.now += 6 * HOUR;
    const id = this.site === "bluesky" ? BigInt(this.now) : (BigInt(this.now) - SITE[this.site]) << SHIFT[this.site];
    this.posts.unshift({ by, id, at: this.now, files, reply });
  }

  private entry(post: Post, at: number): string {
    return this.site === "x" ? `twitter${post.id}_0_${at + 1}` : this.site === "instagram" ? `instagram${post.id + BigInt(at)}` : `bluesky${post.id}_${at + 1}`;
  }

  tip = () => archiveTipFromEntries(this.archive);

  spec(media: Media = this.media, advanced: Partial<JobSpec["advanced"]> = {}, account = this.account): JobSpec {
    return { site: this.site, account, folder: this.account, media, layout: { kind: "byType" }, simulate: false, advanced: { ...DEFAULT_ADVANCED, ...advanced } };
  }

  /** What gallery-dl walks through for an address. */
  private listed(url: string, feed: Post[]): Post[] {
    if (this.photosFirst === "no" || !url.includes("/media")) return feed;
    const only = new URL(url).searchParams.get("filter");
    return (["photo", "video"] as const).filter((kind) => !only || only === kind).flatMap((kind) => feed.filter(({ files }) => files.includes(kind === "photo" ? "image" : "video")));
  }

  /** One download. It is cut off after `budget` new files; how it is cut off decides what the record says. */
  run(spec: JobSpec, budget: number, cut: RunStatus, feed = this.posts.filter(({ by }) => by === spec.account)): Run {
    this.now += HOUR;
    const startedAt = this.now;
    const counts = { saved: 0, skipped: 0, failed: 0 };
    const { range, abortAfterSkipped = Infinity } = spec.advanced;
    const cutoff = cutoffOf(spec);
    let status: RunStatus = "done";
    steps: for (const { label, argv } of buildCommand(spec, { ...settingsOf(), photosFirst: this.photosFirst === "known" })) {
      let [seen, inRow] = [0, 0];
      walk: for (const post of this.listed(argv.at(-1)!, feed)) {
        const isOlder = cutoff !== undefined && (this.site === "bluesky" ? post.at <= Number(cutoff) * 1000 : post.id <= BigInt(cutoff));
        if (isOlder) break;
        if (spec.dateTo && post.at >= Date.parse(spec.dateTo) + 24 * HOUR) continue;
        for (const [at, kind] of post.files.entries()) {
          if (!takes(spec, post, kind) || (label !== "all" && label !== `${kind}s`)) continue;
          if (seen++ === range) break walk;
          const entry = this.entry(post, at);
          if (this.archive.has(entry)) {
            counts.skipped++;
            if (++inRow >= abortAfterSkipped) break walk;
            continue;
          }
          inRow = 0;
          if (counts.saved >= budget) {
            status = cut;
            break steps;
          }
          counts.saved++;
          this.archive.add(entry);
        }
      }
    }
    this.now += HOUR;
    // The app never got to write what a run that was cut off with it had saved.
    const known = status === "interrupted" ? { saved: 0, skipped: 0, failed: 0 } : counts;
    const newestPostId = status === "done" ? tipForSpec(spec, this.tip()) : undefined;
    const run = runOf(`${new Date(startedAt).toISOString().slice(0, 19).replace(/:/g, "-")}_${this.account}`, spec, { status, counts: known, startedAt: new Date(startedAt).toISOString(), ...(newestPostId ? { newestPostId } : {}) });
    this.runs.unshift(run);
    return run;
  }

  /** Undefined where there is nothing to update: the folder holds single posts only. */
  update(budget: number, cut: RunStatus): Run | undefined {
    const source = { site: this.site as SiteId, account: this.account };
    const plan = buildUpdateSpec(this.account, { folder: this.account, layout: "byType" }, this.runs, settingsOf({ defaultMedia: this.media }), { archiveTip: this.tip(), from: { sites: [this.site], source, guessed: false, gap: this.gap } });
    if (!plan.ok) {
      expect(this.runs.every(({ spec }) => spec.site === "url"), plan.error).toBe(true);
      return undefined;
    }
    return this.run(plan.data.spec, budget, cut);
  }

  /** An update of 1.2.15 or older, still in the history: it stopped at the newest file that was here, whatever was missing under it. */
  oldUpdate(budget: number, cut: RunStatus, stop: 20 | undefined): void {
    const newest = tipForSpec(this.spec(), this.tip());
    if (newest) this.run(this.spec(this.media, { ...(stop ? { abortAfterSkipped: stop } : {}), ...cutoffSetting(this.spec(), newest) }), budget, cut);
  }

  /** The history as Settings limits it, or emptied by hand. What the lost runs knew stays in `gallery.json`. */
  forget(runs: readonly Run[]): void {
    const gone = new Set(runs.map(({ id }) => id));
    this.gap = gapToKeep(this.runs, gone, this.gap);
    this.runs = this.runs.filter(({ id }) => !gone.has(id));
  }

  /** The account's folder goes to the Recycle Bin, with its archive. Its runs stay in the history. */
  remove(): void {
    this.now += HOUR;
    this.archive.clear();
    this.gap = { at: new Date(this.now).toISOString() };
  }

  /** One post downloaded by its link, into the account's folder. */
  link(at: number, asId: boolean, media: Media): void {
    const post = this.posts[at];
    if (!post) return;
    const { by } = post;
    const page = { x: `https://x.com/${by}/status/${post.id}`, instagram: `https://www.instagram.com/${by}/p/abc/`, bluesky: `https://bsky.app/profile/${by}/post/abc` }[this.site];
    const spec: JobSpec = asId && this.site === "x" ? { ...this.spec(media), account: by, postId: `${post.id}` } : { ...this.spec("all"), site: "url", account: page, folder: this.account };
    this.run(spec, Infinity, "failed", [post]);
  }

  missing(spec: JobSpec): number {
    const { account, media } = spec;
    return this.posts.filter(({ by }) => by === account).reduce((sum, post) => sum + post.files.filter((kind, at) => takes(spec, post, kind) && (media === "all" || media === `${kind}s`) && !this.archive.has(this.entry(post, at))).length, 0);
  }
}

const cut = fc.constantFrom<RunStatus>("failed", "stopped", "interrupted");
// From 20 on, a download that stops at 20 files it has stops above the posts that are missing.
const budget = fc.option(fc.oneof(fc.integer({ min: 0, max: 19 }), fc.integer({ min: 20, max: 30 })), { nil: Infinity, freq: 2 });
const files = fc.array(fc.constantFrom("image" as const, "video" as const), { minLength: 1, maxLength: 3 });
const action = fc.oneof(
  { weight: 4, arbitrary: fc.record({ do: fc.constant("post" as const), second: fc.boolean(), reply: fc.boolean(), posts: fc.oneof(fc.array(files, { minLength: 1, maxLength: 8 }), fc.array(files, { minLength: 1, maxLength: 40 })) }) },
  { weight: 5, arbitrary: fc.record({ do: fc.constant("update" as const), budget, cut }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("download" as const), budget, cut, stop: fc.constantFrom(undefined, 20), range: fc.constantFrom(undefined, undefined, 3), old: fc.boolean(), second: fc.boolean(), media: fc.constantFrom<Media>("all", "images"), small: fc.boolean(), replies: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("forget" as const), keep: fc.nat(3), only: fc.option(fc.nat(4), { nil: undefined }) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("remove" as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("old update" as const), budget, cut, stop: fc.constantFrom(20 as const, undefined) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("link" as const), at: fc.nat(6), asId: fc.boolean(), media: fc.constantFrom<Media>("all", "images", "videos") }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("again" as const), pick: fc.nat(5), budget, cut, freshCutoff: fc.constantFrom(undefined, true) }) },
);
type Action = typeof action extends fc.Arbitrary<infer T> ? T : never;

function play(world: World, actions: readonly Action[], shared = false): void {
  for (const act of actions) {
    if (act.do === "post") for (const post of act.posts) world.post(post, shared && act.second ? world.second : undefined, act.reply);
    else if (act.do === "download") {
      const spec = world.spec(shared ? act.media : world.media, { ...(act.stop ? { abortAfterSkipped: act.stop } : {}), ...(act.range ? { range: act.range } : {}), ...(shared ? { replies: act.replies, ...(act.small ? { filesizeMax: "10M" } : {}) } : {}) }, shared && act.second ? world.second : undefined);
      world.run(act.old && world.posts[3] ? { ...spec, dateTo: new Date(world.posts[3].at).toISOString().slice(0, 10) } : spec, act.budget, act.cut);
    } else if (act.do === "again") {
      const run = world.runs[act.pick];
      if (run) world.run(runAgainSpec(run, world.runs, { archiveTip: world.tip(), freshCutoff: act.freshCutoff, gap: world.gap }), act.budget, act.cut);
    } else if (act.do === "forget") {
      if (!shared) world.forget(act.only === undefined ? world.runs.slice(act.keep) : world.runs.slice(act.only, act.only + 1));
    } else if (act.do === "remove") {
      if (!shared) world.remove();
    } else if (act.do === "old update") world.oldUpdate(act.budget, act.cut, act.stop);
    else if (act.do === "link") world.link(act.at, act.asId, act.media);
    else {
      const run = world.update(act.budget, act.cut);
      // One post saved with other settings says nothing about the account.
      if (run && !shared) expect(run.spec.media).toBe(world.media);
      if (run?.status === "done") expect(world.missing(shared ? run.spec : { ...run.spec, media: world.media }), "files missing after an update that ended well").toBe(0);
    }
  }
}

describe("updates of an account", () => {
  const world = fc.tuple(fc.constantFrom<ModelSite>("x", "instagram", "bluesky"), fc.constantFrom<Media>("all", "all", "images"));
  const actions = fc.array(action, { minLength: 2, maxLength: 12 });
  const last: Action = { do: "update", budget: Infinity, cut: "failed" };
  holds("an update that ends well leaves nothing out, whatever stopped, failed, was asked for or was forgotten before it", [world, actions], ([site, media], acts) => play(new World(site, media), [...acts, last]), { runs: 1500, timeout: 60_000 });
  // Finished without replies, then asked for with them, but cut off before the first file.
  const repliesLater: Action[] = [
    { do: "post", second: false, reply: true, posts: [["image"]] },
    { do: "post", second: false, reply: false, posts: [["image"]] },
    ...[false, true].map((replies): Action => ({ do: "download", budget: replies ? 0 : Infinity, cut: "failed", stop: undefined, range: undefined, old: false, second: false, media: "all", small: false, replies })),
  ];
  holds("also when the folder holds two accounts, or a download takes photos only, small files only or no replies", [world, actions], ([site, media], acts) => play(new World(site, media), [...acts, last], true), {
    runs: 1500,
    timeout: 60_000,
    examples: [[["x", "all"] as [ModelSite, Media], repliesLater]],
  });

  const xActions = fc.tuple(fc.constantFrom<Media>("all", "all", "images", "videos"), actions, fc.boolean());
  holds("also with a gallery-dl that lists an X account's photos before its videos", [xActions], ([media, acts, shared]) => {
    const own = new World("x", media);
    own.photosFirst = "known";
    play(own, [...acts, last], shared);
  }, { runs: 1000, timeout: 60_000 });

  holds("what such a gallery-dl passed over while grabberX didn't know of it comes with the first update after the repair", [fc.array(files, { minLength: 1, maxLength: 12 }), fc.array(files, { minLength: 1, maxLength: 12 }), fc.nat(3)], (before, later, forgotten) => {
    const own = new World("x", "all");
    for (const post of before) own.post(post);
    own.update(Infinity, "failed");
    own.photosFirst = "unknown";
    for (const post of later) {
      own.post(post);
      own.update(Infinity, "failed");
    }
    own.forget(own.runs.slice(own.runs.length - forgotten));
    own.photosFirst = "no";
    own.now += HOUR;
    own.gap = { at: new Date(own.now).toISOString() };
    const run = own.update(Infinity, "failed")!;
    expect(own.missing(run.spec)).toBe(0);
  }, { runs: 300, examples: [[[["image"]], [["video"], ["image"]], 0] as [Post["files"][], Post["files"][], number]] });

  holds("after a finished update, the next one looks only at what is new", [world, actions, fc.array(files, { maxLength: 12 })], ([site, media], acts, news) => {
    const own = new World(site, media);
    play(own, [...acts, last]);
    if (own.runs[0]?.status !== "done" || own.runs[0].spec.site === "url") return;
    const before = own.missing(own.runs[0].spec);
    for (const post of news) own.post(post);
    const next = own.update(Infinity, "failed")!;
    return next.counts.skipped <= 40 && next.counts.saved === own.posts.slice(0, news.length).reduce((sum, post) => sum + post.files.filter((kind) => next.spec.media === "all" || next.spec.media === `${kind}s`).length, 0) + before;
  }, { runs: 500, timeout: 60_000 });
});

/**
 * Not a sample: every history of up to `PROVE` steps made of these, one of each kind that ever mattered, after which an
 * update has to leave nothing out. Five steps are 760,000 histories for each site: `PROVE=5 npm test -- update-model`.
 */
const STEPS: readonly Action[] = [
  { do: "post", second: false, reply: false, posts: [["image"]] },
  { do: "post", second: false, reply: false, posts: Array.from({ length: 24 }, () => ["image" as const]) },
  { do: "update", budget: Infinity, cut: "failed" },
  { do: "update", budget: 22, cut: "failed" },
  { do: "update", budget: 22, cut: "interrupted" },
  { do: "download", budget: Infinity, cut: "failed", stop: 20, range: undefined, old: false, second: false, media: "all", small: false, replies: true },
  { do: "download", budget: Infinity, cut: "failed", stop: undefined, range: 3, old: false, second: false, media: "all", small: false, replies: true },
  { do: "download", budget: 22, cut: "stopped", stop: undefined, range: undefined, old: false, second: false, media: "all", small: false, replies: true },
  { do: "forget", keep: 0, only: undefined },
  { do: "forget", keep: 0, only: 0 },
  { do: "remove" },
  { do: "old update", budget: Infinity, cut: "failed", stop: undefined },
  { do: "link", at: 1, asId: false, media: "all" },
  { do: "link", at: 1, asId: true, media: "videos" },
  { do: "again", pick: 0, budget: Infinity, cut: "failed", freshCutoff: undefined },
];

const depth = Number(process.env.PROVE) || 3;
describe("every short history", () => {
  it.each<ModelSite>(["x", "instagram", "bluesky"])(`of up to ${depth} steps on %s leaves nothing out`, (site) => {
    const total = STEPS.length ** depth;
    for (let number = 0; number < total; number += 1) {
      const steps = Array.from({ length: depth }, (_, at) => STEPS[Math.floor(number / STEPS.length ** at) % STEPS.length]!);
      try {
        // Nothing can be missed before there are posts.
        play(new World(site, "all"), [STEPS[1]!, ...steps, { do: "update", budget: Infinity, cut: "failed" }]);
      } catch (error) {
        throw new Error(`After ${JSON.stringify(steps.map(({ do: what, ...rest }) => ("posts" in rest ? `${what} ${rest.posts.length}` : [what, rest])))}`, { cause: error });
      }
    }
  }, 3_600_000);
});

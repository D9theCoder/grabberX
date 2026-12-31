/**
 * A model of an account that a phone downloads by itself: a site's feed that grows, pages of it, files that can't be had, a
 * connection that goes, an app that is closed, and a PC that may know the account too. The downloads in it are made by the
 * real code (`phoneJob`). Who walks down the list is given from outside: the model's own walker, or `grabberx_walk.py`.
 */
import { FAILED_FILES } from "./phone-walker";
import type { Fault, Listed, Walker } from "./phone-walker";
import { coverAfter } from "../src/lib/phone-walk";
import type { Cover, Facts, Walk } from "../src/lib/phone-walk";
import { needsArchive, phoneJob, phoneUpdateSpec } from "../src/lib/phone-downloads";
import type { PhoneKnown } from "../src/lib/phone-downloads";
import { DEFAULT_ADVANCED } from "../src/lib/spec";
import type { JobSpec, Media } from "../src/lib/spec";

export type WorldSite = "x" | "instagram" | "tiktok" | "bluesky" | "reddit" | "fapello";
export type FileKind = "image" | "video";
const HOUR = 3_600_000;
export const DIRS = { root: "/m", archives: "/a", parts: "/p" };
export const PAGE = 5;

interface Post extends Listed {
  kinds: FileKind[];
}

export interface WorldJob {
  id: number;
  spec: JobSpec;
  steps: string[][];
  walk: Walk | null;
  key?: string;
  status: "queued" | "done" | "failed" | "stopped";
  step: number;
  saved: number;
  skipped: number;
  files: string[];
  synced: boolean;
  /** What its log says of the phone's clock, from the site's first answer on. */
  clocks: number[];
  /** By the site's clock. */
  begunAt: number;
  startedAt: number;
  endedAt: number;
}

/** How a download is cut off: after so many files that were fetched and pages that were asked for. */
export interface Cut {
  after: number;
  how: "failed" | "stopped" | "closed";
}

export class PhoneWorld {
  now = Date.UTC(2026, 0, 5, 12);
  /** How far the phone's clock is ahead of the world's. */
  skew = 0;
  /** The account lets go of its oldest post before each download. */
  isTrimmed = false;
  posts: Post[] = [];
  /** What the phone's own archive holds, and what the PC's does. */
  archive = new Set<string>();
  jobs: WorldJob[] = [];
  walks = new Map<string, { walk: Walk; at: number }>();
  /** Files the site can't give now. */
  broken = new Set<string>();
  /** Files the site says it doesn't have. After a few days nobody waits for them. */
  gone = new Set<string>();
  /** Files that were asked for until the phone gave them up. */
  givenUp = new Set<string>();
  /** The site forgot every place in its list: it says nothing of an old one, begins at the top, or somewhere below. */
  places: "good" | "nothing" | "top" | "below" = "good";
  /** The post an Instagram account put at the top of its list. */
  pinned: string | undefined;
  /** X's photos come before its videos, as gallery-dl listed them for three weeks in 2026. */
  photosFirst = false;
  /** A page of the list that is answered wrongly. */
  fault: Fault | undefined;
  /** The PC's plan, while it knows the account. */
  plan: JobSpec | null = null;
  pages = 0;
  ids = 0;

  constructor(
    readonly site: WorldSite,
    readonly walker: Walker,
  ) {}

  get account(): string {
    return this.site === "bluesky" ? "alice.example" : "alice";
  }

  private point(at: number): bigint {
    if (this.site === "x") return (BigInt(at) - BigInt("1288834974657")) << BigInt(22);
    if (this.site === "instagram") return (BigInt(at) - BigInt("1314220021721")) << BigInt(23);
    if (this.site === "tiktok") return BigInt(Math.floor(at / 1000)) << BigInt(32);
    return BigInt(Math.floor(at / 1000));
  }

  /** `apart`: a day or more goes by, so the days of slack a site without ids gets don't hide a fault. */
  post(kinds: FileKind[], hours = 60, daysAhead = 0): void {
    this.now += hours * HOUR;
    // One post holds photos or a video there.
    if (this.site !== "x" && this.site !== "instagram") kinds = kinds.includes("video") ? ["video"] : kinds;
    if (this.site === "fapello") kinds = kinds.slice(0, 1);
    // Only Bluesky takes the poster's word for the time.
    const isAhead = this.site === "bluesky" && daysAhead > 0;
    const point = this.point(this.now + (isAhead ? daysAhead * 24 * HOUR + HOUR / 2 : 0));
    const id = `${this.ids++}`;
    const files = kinds.map((kind, at) => ({ kind, entry: this.entry(point, at, kind) }));
    this.posts.unshift({ point: `${point}`, id, kinds, files, ...(isAhead ? { place: `${this.point(this.now)}` } : {}) });
  }

  /** The account's oldest posts go. */
  trim(posts: number, always = false): void {
    this.isTrimmed ||= always;
    this.posts = this.posts.filter((post, at) => post.id === this.pinned || at < Math.max(1, this.posts.length - posts));
  }

  setClock(days: number): void {
    this.skew = days * 24 * HOUR;
  }

  /** As gallery-dl writes it into its archive. */
  entry(point: bigint, at: number, kind: FileKind): string {
    if (this.site === "x") return `twitter${point}_0_${at + 1}`;
    if (this.site === "instagram") return `instagram${point + BigInt(at)}`;
    if (this.site === "tiktok") return kind === "video" ? `tiktok${point}_0_` : `tiktok${point}_${at + 1}_${point}-${at}`;
    if (this.site === "fapello") return `fapello${kind === "video" ? "video" : "photo"}_alice_${point}`;
    return `${this.site}${point}-${at}`;
  }

  spec(media: Media = "all", advanced: Partial<JobSpec["advanced"]> = {}, more: Partial<JobSpec> = {}): JobSpec {
    const of = this.site === "fapello" ? { site: "url" as const, account: "https://fapello.com/alice/" } : { site: this.site, account: this.account };
    return { ...of, media, layout: { kind: "byType" }, simulate: false, advanced: { ...DEFAULT_ADVANCED, cookies: { browser: "none" }, ...advanced }, ...more };
  }

  /** When the site first gave up early. It doesn't do so for good: that would be the end of the list. */
  private gaveUpAt = 0;

  private faultNow(): Fault | undefined {
    // TikTok's list can also end too soon with a page of posts.
    if (this.fault?.how !== "empty" && !(this.site === "tiktok" && this.fault?.how === "partial")) return this.fault;
    this.gaveUpAt ||= this.now;
    return this.now - this.gaveUpAt < 40 * HOUR ? this.fault : undefined;
  }

  known(spec: JobSpec): PhoneKnown {
    const walks = [...this.walks.values()].sort((a, b) => b.at - a.at).map(({ walk }) => walk);
    const known: PhoneKnown = { plan: this.plan, onPc: this.plan !== null, runs: this.jobs, walks };
    return needsArchive(spec, known) ? { ...known, entries: [...this.archive] } : known;
  }

  queue(asked: JobSpec, isUpdate: boolean): WorldJob {
    this.now += HOUR;
    const { spec, steps, walk, walkKey } = JSON.parse(JSON.stringify(phoneJob(asked, DIRS, this.known(asked), isUpdate, this.now + this.skew))) as ReturnType<typeof phoneJob>;
    const job: WorldJob = { id: this.ids++, spec, steps, walk, key: walkKey, status: "queued", step: 0, saved: 0, skipped: 0, files: [], synced: false, clocks: [], begunAt: 0, startedAt: 0, endedAt: 0 };
    this.jobs.unshift(job);
    return job;
  }

  updateSpec = (): JobSpec | null => phoneUpdateSpec(this.plan, this.jobs);

  /** As `Downloads.kt` does it. A job that the closed app left in line goes on when it is called again. */
  async run(job: WorldJob, cut?: Cut): Promise<WorldJob> {
    this.now += HOUR;
    if (this.isTrimmed) this.trim(1);
    job.begunAt ||= this.now;
    job.startedAt ||= this.now + this.skew;
    job.endedAt = this.now + this.skew;
    const left = { count: cut?.after ?? Infinity };
    let status: WorldJob["status"] = "done";
    const steps = job.saved > 0 ? job.steps.map((argv) => (argv.includes("-T") ? argv.toSpliced(argv.indexOf("-T"), 2) : argv)) : job.steps;
    for (let index = job.step; index < steps.length; index++) {
      job.step = index;
      const code = await this.walker({
        site: this.site,
        argv: steps[index]!,
        before: job.walk?.facts?.[index] ?? null,
        posts: this.posts,
        pinned: this.pinned,
        photosFirst: this.photosFirst,
        fault: this.faultNow(),
        page: PAGE,
        archive: this.archive,
        broken: this.broken,
        gone: this.gone,
        now: this.now + this.skew,
        siteNow: this.now,
        places: this.places,
        left,
        isStop: cut?.how !== "failed",
        onPage: () => void this.pages++,
        onSaved: (entry) => {
          job.saved++;
          job.files.push(entry);
        },
        onClock: (ahead) => void job.clocks.push(ahead),
        onSkipped: () => void job.skipped++,
        onFacts: (facts) => this.note(job, index, facts),
      });
      if (code === "stopped") {
        if (cut!.how === "closed") return job;
        status = "stopped";
        break;
      }
      if (code === FAILED_FILES) continue;
      if (code !== 0) {
        status = "failed";
        break;
      }
    }
    if (status === "done" && (job.walk?.owes || job.walk?.facts?.some((facts) => (facts?.missed ?? []).length > 0 || facts?.failed))) status = "failed";
    job.status = status;
    return job;
  }

  private note(job: WorldJob, index: number, facts: Facts): void {
    if (!job.walk) return;
    const order = job.walk.orders[index];
    const all = job.walk.facts ?? [];
    job.walk = JSON.parse(JSON.stringify({ ...job.walk, facts: Object.assign([...Array.from({ length: index }, (_, at) => all[at] ?? null)], { [index]: facts }) })) as Walk;
    if (order?.role === "post" && coverAfter(job.walk)?.missed.some(({ url, over }) => over && url === order.url)) {
      const post = this.posts.find((entry) => isOf(order.url, entry));
      for (const { entry } of post?.files ?? []) if (!this.archive.has(entry)) this.givenUp.add(entry);
    }
    this.walks.set(job.key!, { walk: job.walk, at: ++this.ids });
  }

  async update(cut?: Cut): Promise<WorldJob | null> {
    const waiting = this.jobs.find((job) => job.status === "queued");
    if (waiting) return this.run(waiting, cut);
    const spec = this.updateSpec();
    return spec && this.run(this.queue(spec, true), cut);
  }

  /** The files of posts between two points that this media takes and that aren't here. */
  missing(media: Media, archive = this.archive, among: readonly Post[] = this.posts): string[] {
    return among.flatMap(({ files }) => files.filter(({ kind, entry }) => (media === "all" || media === `${kind}s`) && !archive.has(entry) && !this.givenUp.has(entry)).map(({ entry }) => entry));
  }

  /** Whether the end of a list is still to be looked at again on another day, by updates like the last. */
  isDoubted(): boolean {
    const last = [...this.walks.values()].sort((a, b) => b.at - a.at)[0];
    return Boolean(last && coverAfter(last.walk)?.holes.some(({ ends }) => ends));
  }

  /** Files under a list's end that the phone doesn't believe yet. A download can end well with those missing: it is all the site had. */
  doubted(): Set<string> {
    // Not one post was listed. The next update begins anew.
    if ([...this.walks.values()].some(({ walk }) => (coverAfter(walk)?.upTo ?? "0") === "0")) return new Set(this.posts.flatMap(({ files }) => files.map(({ entry }) => entry)));
    const tails = [...this.walks.values()].flatMap(({ walk }) => coverAfter(walk)?.holes.filter(({ to, ends }) => ends && to === undefined) ?? []);
    return new Set(this.posts.filter(({ point, place }) => tails.some(({ seen }) => BigInt(place ?? point) < BigInt(seen))).flatMap(({ files }) => files.map(({ entry }) => entry)));
  }

  /** Files the PC doesn't know of and gets from the phone: with the next sync, or once the phone has them. */
  onTheWay(): Set<string> {
    const late = [...this.walks.values()].flatMap(({ walk }) => coverAfter(walk)?.missed.filter((entry) => entry.late) ?? []);
    const awaited = this.posts.filter((post) => late.some(({ url }) => isOf(url, post))).flatMap(({ files }) => files.map(({ entry }) => entry));
    return new Set([...this.jobs.filter(({ synced }) => !synced).flatMap(({ files }) => files), ...awaited]);
  }

  /** The posts there were when a download began: one that goes on after the app was closed leaves newer ones to the next. */
  postsOf = (job: WorldJob): Post[] => this.posts.filter(({ point, place, id }) => id !== this.pinned && BigInt(place ?? point) <= this.point(job.begunAt));

  /**
   * What is missing although the phone believes that it is here. It never may be anything, but for a pinned post: that one
   * comes first in every update, wherever it stood when a download went on in the middle.
   */
  lies(): string[] {
    return [...this.walks.values()].flatMap(({ walk }) => {
      const cover = coverAfter(walk);
      return cover ? this.missing(walk.of.media, this.archive, this.posts.filter((post) => post.id !== this.pinned && isCovered(cover, post))) : [];
    });
  }
}

const isOf = (url: string, { point, id }: Post) => url.endsWith(`/${id}`) || url.endsWith(`/${point}`) || url.endsWith(`/${id}/`) || url.endsWith(`/${point}/`);

const isCovered = (cover: Cover, post: Post): boolean => {
  const at = BigInt(post.place ?? post.point);
  if (at > BigInt(cover.upTo)) return false;
  if (cover.holes.some(({ seen, to }) => at < BigInt(seen) && (to === undefined || at > BigInt(to)))) return false;
  return !cover.missed.some(({ url }) => isOf(url, post));
};

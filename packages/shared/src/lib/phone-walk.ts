/**
 * How far down an account this phone has everything, and what its next download reads (ADR-52). The phone's gallery-dl says
 * how far each walk down the list got (`grabberx_walk.py`); here is what that means. Pure.
 */
import { buildCommand } from "./command";
import type { JobSpec, Settings, Step } from "./spec";
import { isOnePostRun } from "./shared-link";
import { isStory, takesPosts } from "./stories";
import { checkpointFromIso, cutoffSetting, cutoffSiteOf, DATE_CUTOFF_BUFFER_MS, isDateCutoff } from "./twitter-id";
import type { CutoffSite } from "./twitter-id";
import { asksForAllOf, sameAccount } from "./whole-run";

/** A post, or a moment on a site whose posts are told apart by their time: what an update stops at (`cutoffOf`). */
type Point = string;

/** A place in the site's list to go on from. `seen` is the last post before it that was dealt with. */
interface Place {
  cursor: string;
  seen: Point;
}

/** Posts a download that was cut off never got to: those older than `seen` and newer than `to`, or all older ones. */
export interface Hole extends Place {
  to?: Point;
  /** The list ended at this post, above `to`. When it does so again there is nothing more, and not a site that gave up early. */
  ends?: Point;
}

/** A post with a file that couldn't be downloaded. */
export interface Missed {
  at: Point;
  url: string;
  /** How often it was asked for again since, on how many days of those the site no longer had it, and the last day. */
  tries?: number;
  gone?: number;
  day?: number;
  /** Nobody waits for it any more. Kept, as a list that is read again would bring it up as new. */
  over?: true;
}

/** The phone has every post up to `upTo`, but for the holes (newest first) and what is missed. */
export interface Cover {
  upTo: Point;
  holes: Hole[];
  missed: Missed[];
  /** As a hole's, for a list that ended above `upTo`. */
  ends?: Point;
}

/** What a step is to do. It is handed to `grabberx_walk.py` as well. */
export type Order =
  /** From the newest post down to `stop`, or to the end. Posts older than `floor` weren't asked for; nobody waits for `over`. */
  | { role: "news"; site: CutoffSite; stop?: Point; floor?: Point; over?: string[] }
  /** What a download that was cut off left. */
  | ({ role: "rest"; site: CutoffSite; over?: string[] } & Hole)
  /** One post whose file couldn't be downloaded. */
  | { role: "post"; site: CutoffSite; at: Point; url: string };

/** What `grabberx_walk.py` says of a step. */
export interface Facts extends Partial<Place> {
  top?: Point;
  low?: Point;
  missed?: Missed[];
  ended?: boolean;
  gone?: boolean;
  /** Days since 1970, for a post that was asked for again. */
  day?: number;
}

/** What a download asked for, as far as another has to ask for the same to go on from it. */
type Asked = Pick<JobSpec, "site" | "account" | "accountId" | "media" | "dateFrom" | "dateTo"> & {
  advanced: Pick<JobSpec["advanced"], "retweets" | "replies" | "filesizeMin" | "filesizeMax">;
};

/** Kept with a download, and with its folder once it has something to say. */
export interface Walk {
  of: Asked;
  /** What was so before it. */
  before: Cover | null;
  /** By step; null for one that reads no list. */
  orders: (Order | null)[];
  facts?: (Facts | null)[];
  /** Something stays missing even if every step goes well. */
  owes?: true;
}

const newer = (a: Point, b: Point) => BigInt(a) > BigInt(b);
const max = (a: Point, b: Point) => (newer(a, b) ? a : b);

/** The rest of what a cover lacks once every post newer than `down` was looked at; at or below it nothing changes. */
function above(holes: readonly Hole[], down: Point): Hole[] {
  return holes.filter((hole) => !newer(hole.seen, down) || hole.to === undefined || newer(down, hole.to)).map((hole) => (newer(hole.seen, down) ? { ...hole, seen: down } : hole));
}

/** What is missed after a look at every post newer than `down`: how often one was tried goes on counting. */
function withMissed(before: readonly Missed[], now: readonly Missed[], down?: Point): Missed[] {
  const known = new Map(before.map((entry) => [entry.url, entry]));
  const left = new Map(before.filter((entry) => entry.over || down === undefined || !newer(entry.at, down)).map((entry) => [entry.url, entry]));
  for (const entry of now) left.set(entry.url, { ...known.get(entry.url), ...entry });
  return [...left.values()];
}

/** For a site that goes by time, posts that show up late are looked for again (`checkpointFromIso`). */
const settled = (site: CutoffSite, top: Point): Point => (isDateCutoff(site) ? String(BigInt(top) - BigInt(DATE_CUTOFF_BUFFER_MS / 1000)) : top);

function afterNews(cover: Cover | null, order: Extract<Order, { role: "news" }>, facts: Facts): Cover | null {
  const { top, low } = facts;
  // Nothing was listed: the account may be empty, or the site said nothing.
  if (top === undefined || low === undefined) return cover;
  const { stop, floor } = order;
  const upTo = cover ? max(cover.upTo, settled(order.site, top)) : settled(order.site, top);
  const missed = facts.missed ?? [];
  // A list that ends above the post it was to stop at was cut short by the site, or those posts are gone. Seen twice, they are.
  const isShort = stop !== undefined && newer(low, floor === undefined ? stop : max(stop, floor));
  const ends = facts.ended && isShort ? { ends: low } : {};
  if (facts.ended && (!isShort || cover?.ends === low)) {
    return stop === undefined ? { upTo, holes: [], missed } : { upTo, holes: above(cover?.holes ?? [], stop), missed: withMissed(cover?.missed ?? [], missed, stop) };
  }
  // No further than before, but what failed is counted, so nobody waits for it for good.
  if (facts.cursor === undefined || facts.seen === undefined) return cover && { ...cover, ...ends, missed: withMissed(cover.missed, missed) };
  const place = { cursor: facts.cursor, seen: facts.seen };
  if (!cover) return { upTo, holes: [place], missed };
  // It got below what was here already, into an older hole or past it.
  if (!newer(place.seen, cover.upTo)) return { upTo, holes: intoHoles(cover.holes, place), missed: withMissed(cover.missed, missed, place.seen) };
  return { upTo, holes: [{ ...place, to: cover.upTo, ...ends }, ...cover.holes], missed: withMissed(cover.missed, missed) };
}

/** The holes once everything down to a place was looked at, from where the first that is left can go on. */
function intoHoles(holes: readonly Hole[], place: Place): Hole[] {
  return above(holes, place.seen).map((hole) => (hole.seen === place.seen ? { ...hole, ...place } : hole));
}

function afterRest(cover: Cover | null, order: Extract<Order, { role: "rest" }>, facts: Facts): Cover | null {
  const at = cover?.holes.findIndex((hole) => hole.to === order.to) ?? -1;
  if (!cover || at < 0) return cover;
  const hole = cover.holes[at]!;
  const missed = withMissed(cover.missed, facts.missed ?? []);
  const holes = (left: Hole[]) => [...cover.holes.slice(0, at), ...left, ...cover.holes.slice(at + 1)];
  const { low } = facts;
  if (facts.ended && low !== undefined && (hole.to === undefined || !newer(low, hole.to) || hole.ends === low)) return { ...cover, holes: holes([]), missed };
  const ends = facts.ended && low !== undefined ? { ends: low } : {};
  const place = facts.cursor !== undefined && facts.seen !== undefined && newer(hole.seen, facts.seen) ? { cursor: facts.cursor, seen: facts.seen } : {};
  return { ...cover, holes: holes([{ ...hole, ...place, ...ends }]), missed };
}

/** After so many days on which the site didn't have the file, it is gone. */
const GONE_AFTER = 3;
/** Refused so often, over weeks, it was never for this phone. */
const TRIES = 10;
/** How many days a post is left alone after so many tries. The last one holds from then on. */
const WAITS = [0, 0, 1, 3, 7];

/** Whether a post is to be asked for on this day. A clock that was ahead once must not hold it back. */
const isDue = ({ tries = 0, day, over }: Missed, today: number): boolean => !over && (day === undefined || day > today || today - day >= WAITS[Math.min(tries, WAITS.length - 1)]!);

function afterPost(cover: Cover | null, order: Extract<Order, { role: "post" }>, facts: Facts): Cover | null {
  if (!cover) return cover;
  const missed = cover.missed.flatMap((entry) => {
    if (entry.url !== order.url) return [entry];
    if (!facts.ended) return [entry];
    if ((facts.missed ?? []).length === 0) return [];
    const tries = (entry.tries ?? 0) + 1;
    const gone = facts.gone ? (entry.gone && entry.day === facts.day ? entry.gone : (entry.gone ?? 0) + 1) : 0;
    if (gone >= GONE_AFTER || tries >= TRIES) return [{ at: entry.at, url: entry.url, over: true as const }];
    return [{ at: entry.at, url: entry.url, tries, ...(gone ? { gone } : {}), ...(facts.day === undefined ? {} : { day: facts.day }) }];
  });
  return { ...cover, missed };
}

/** What the phone has after a download, whether it got to its end, was cut off, or still goes. */
export function coverAfter({ before, orders, facts = [] }: Walk): Cover | null {
  return orders.reduce<Cover | null>((cover, order, at) => {
    const said = facts[at];
    if (!order || !said) return cover;
    return order.role === "news" ? afterNews(cover, order, said) : order.role === "rest" ? afterRest(cover, order, said) : afterPost(cover, order, said);
  }, before);
}

/** What the PC says it has everything of, with what the phone knows. Nothing is missing at or below `point`. */
export function withPoint(cover: Cover | null, point: Point | undefined): Cover | null {
  if (point === undefined) return cover;
  if (!cover) return { upTo: point, holes: [], missed: [] };
  const holes = cover.holes.filter((hole) => newer(hole.seen, point)).map((hole) => (hole.to === undefined || newer(point, hole.to) ? { ...hole, to: point } : hole));
  const { ends } = cover;
  return { upTo: max(cover.upTo, point), holes: newer(cover.upTo, point) ? holes : [], ...(ends && !newer(point, cover.upTo) ? { ends } : {}), missed: cover.missed.filter((entry) => entry.over || newer(entry.at, point)) };
}

const askedOf = ({ site, account, accountId, media, dateFrom, dateTo, advanced }: JobSpec): Asked => ({
  site,
  account,
  media,
  ...(accountId === undefined ? {} : { accountId }),
  ...(dateFrom ? { dateFrom } : {}),
  ...(dateTo ? { dateTo } : {}),
  advanced: {
    retweets: advanced.retweets,
    replies: advanced.replies,
    ...(advanced.filesizeMin ? { filesizeMin: advanced.filesizeMin } : {}),
    ...(advanced.filesizeMax ? { filesizeMax: advanced.filesizeMax } : {}),
  },
});

/** Under what a folder keeps a walk: one for each thing that was asked of its account. */
export const walkKey = (walk: Walk): string => JSON.stringify(walk.of);

/** Whether a walk looked at all that `target` wants. */
function answers({ of }: Walk, target: JobSpec): boolean {
  if (of.dateFrom !== target.dateFrom || of.dateTo !== target.dateTo) return false;
  const known = of as JobSpec;
  const isSame = of.accountId !== undefined && target.accountId !== undefined && of.site === target.site ? of.accountId === target.accountId : sameAccount(known, target);
  return isSame && asksForAllOf({ ...known, account: target.account }, target);
}

/** What the folder's walks say of the account. `walks`: newest first. Undefined when none was of it. */
export function coverOfWalks(target: JobSpec, walks: readonly Walk[]): Cover | null | undefined {
  const walk = walks.find((entry) => answers(entry, target));
  return walk && coverAfter(walk);
}

/** Whether a download reads the account's posts in an order that lets a later one stop early. */
export const canWalk = (spec: JobSpec): boolean => takesPosts(spec) && !spec.simulate && !isOnePostRun(spec) && spec.advanced.range === undefined && cutoffSiteOf(spec) !== null;

/** With no point to stop at. */
export function withoutStop(spec: JobSpec): JobSpec {
  const { abortAfterSkipped: _files, sincePostId: _id, sinceTime: _time, ...advanced } = spec.advanced;
  return { ...spec, advanced };
}

const stopAt = (spec: JobSpec, point: Point | undefined): JobSpec => {
  const free = withoutStop(spec);
  return point === undefined ? free : { ...free, advanced: { ...free.advanced, ...cutoffSetting(free, point) } };
};

/** The spec as the PC gets told of it: everything above this point is here once the download is done. */
export const stopOf = (spec: JobSpec, cover: Cover | null): JobSpec => stopAt(spec, cover ? (cover.holes.length > 0 ? cover.holes.at(-1)!.to : cover.upTo) : undefined);

/** Posts asked for again in one update. The others wait for the next, so an account with many costs no more than this. */
export const RETRIES = 10;

const one = ({ content: _content, ownContent: _own, dateFrom: _from, dateTo: _to, ...spec }: JobSpec, url: string, folder: string): JobSpec => {
  const free = withoutStop(spec);
  const id = spec.site === "x" ? /\/status\/(\d+)$/.exec(url)?.[1] : undefined;
  if (id) return { ...free, postId: id };
  const { accountId: _id, ...rest } = free;
  return { ...rest, site: "url", account: url, folder };
};

export interface WalkStep {
  step: Step;
  /** What it was built from: the account with its point to stop at, or one post. */
  of: JobSpec;
  order: Order | null;
}

/**
 * A download's steps: what is new, what one that was cut off left, posts whose files are missing, and the stories. `isWhole`
 * reads the account to its end, whatever is here already. `today`: days since 1970.
 */
export function walkSteps(spec: JobSpec, cover: Cover | null, folder: string, settings: Pick<Settings, "mediaRoot" | "cookies">, today: number, isWhole = false): { steps: WalkStep[]; walk: Walk } {
  const site = cutoffSiteOf(spec)!;
  const stop = isWhole ? undefined : cover?.upTo;
  const posts = (of: JobSpec) => buildCommand(of, settings).filter(({ label }) => !isStory(label));
  const { content: _content, ownContent: _own, ...plain } = spec;
  const floor = spec.dateFrom && checkpointFromIso(site, `${spec.dateFrom}T00:00:00Z`, 0);
  const lost = isWhole ? [] : (cover?.missed ?? []);
  const given = lost.filter((entry) => entry.over).map(({ url }) => url);
  const over = given.length > 0 ? { over: given } : {};
  const news: Order = { role: "news", site, ...(stop === undefined ? {} : { stop }), ...(floor ? { floor } : {}), ...over };
  const down = (point: Point | undefined, order: Order): WalkStep[] => {
    const of = stopAt(plain, point);
    return posts(of).map((step) => ({ step, of, order }));
  };
  const steps = down(stop, news);
  const holes = isWhole ? [] : (cover?.holes ?? []);
  for (const hole of holes) steps.push(...down(hole.to, { role: "rest", site, ...hole, ...over }));
  // The ones tried least come first, and of those the newest.
  const missed = lost.filter((entry) => isDue(entry, today)).sort((a, b) => (a.tries ?? 0) - (b.tries ?? 0) || (newer(a.at, b.at) ? -1 : 1));
  const asked = missed.slice(0, RETRIES);
  for (const { at, url } of asked) {
    const of = one(spec, url, folder);
    steps.push(...buildCommand(of, settings).map((step): WalkStep => ({ step, of, order: { role: "post", site, at, url } })));
  }
  const whole = withoutStop(spec);
  steps.push(...buildCommand(whole, settings).filter(({ label }) => isStory(label)).map((step): WalkStep => ({ step, of: whole, order: null })));
  return { steps, walk: { of: askedOf(spec), before: cover, orders: steps.map(({ order }) => order), ...(lost.filter((entry) => !entry.over).length > asked.length ? { owes: true as const } : {}) } };
}

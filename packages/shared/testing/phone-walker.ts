/** gallery-dl and `grabberx_walk.py` as `phone-world.ts` needs them, in a few lines: fast enough for thousands of histories. */
import type { Facts, Missed, Order } from "../src/lib/phone-walk";

export interface Listed {
  /** What the site's order goes by, and what the post's address ends with. */
  point: string;
  id: string;
  /** Where it stands in the list, if its `point` says something else. */
  place?: string;
  files: { kind: "image" | "video"; entry: string }[];
}

export interface WalkRequest {
  site: string;
  argv: string[];
  before: Facts | null;
  posts: readonly Listed[];
  /** The post the account put at the top of its list, out of its place. */
  pinned?: string;
  /** Only `grabberx_walk.py` is tried with this. */
  photosFirst?: boolean;
  /** A page of the list, counted from 0, that is answered wrongly. The model's own walker knows "empty" alone. */
  fault?: Fault;
  page: number;
  archive: Set<string>;
  broken: ReadonlySet<string>;
  /** Files the site says it doesn't have. */
  gone: ReadonlySet<string>;
  /** Unix milliseconds, by the phone's clock and by the site's. */
  now: number;
  siteNow: number;
  places: "good" | "nothing" | "top" | "below";
  /** Files and pages it may still ask for. */
  left: { count: number };
  /** Whether it is stopped then, or the site refuses to go on. */
  isStop: boolean;
  onPage(): void;
  onSaved(entry: string): void;
  onSkipped?(): void;
  /** How far the phone's clock is ahead, as the log is told. */
  onClock?(milliseconds: number): void;
  onFacts(facts: Facts): void;
}

/**
 * What comes in place of a page: an error beside an empty list or without one, an answer with no list in it, an error once
 * and then an empty list each time, an empty list twice and then the page, or an empty list and no word of an error, as at
 * the end. Or, on X, a page with posts it can't show,
 * or with nothing but posts it says are gone.
 */
export interface Fault {
  at: number;
  how: "refused" | "errors" | "bare" | "failed first" | "empty twice" | "empty" | "partial" | "gone";
}

/** `Engine.FILES`. */
export const FAILED_FILES = -4;
/** gallery-dl's exit code, or that it was stopped. */
export type Walker = (request: WalkRequest) => Promise<number | "stopped"> | number | "stopped";

const CONTINUES = new Set(["x", "instagram", "bluesky", "reddit"]);
/** Their last page says that more may follow, and what follows is empty. */
const ENDS_EMPTY = new Set(["x", "bluesky"]);
const SURE_AFTER = 3;
const ALL_FAIL = 20;

/** The address of a post, which only has to end like the site's own. */
export const addressOf = (site: string, { point, id }: Listed): string =>
  site === "x" ? `https://x.com/i/status/${point}` : site === "tiktok" ? `https://www.tiktok.com/@alice/video/${point}` : site === "instagram" ? `https://www.instagram.com/p/${id}/` : site === "bluesky" ? `https://bsky.app/profile/did:plc:alice/post/${id}` : site === "fapello" ? `https://fapello.com/alice/${point}/` : `https://www.reddit.com/comments/${id}`;

const placeOf = ({ point, place }: Listed) => place ?? point;
/** Their posts go by a time, which the poster's own device can say. */
const BY_DATE = new Set(["bluesky", "reddit"]);

class Cut extends Error {}
class Lost extends Error {}

export const walker: Walker = (request) => {
  const { site, page, archive, broken, left, pinned } = request;
  const posts = [...request.posts.filter(({ id }) => id === pinned), ...request.posts.filter(({ id }) => id !== pinned)];
  const order = request.argv[0] === "--grabberx" ? (JSON.parse(request.argv[1]!) as Order) : null;
  const url = request.argv.at(-1)!.replace(/^tt:/, "");
  const filter = request.argv[request.argv.indexOf("--filter") + 1]!;
  const wants = (kind: string) => filter.includes(kind === "image" ? "'jpg'" : "'mp4'");
  // TikTok's own reader is told by an option (ADR-51).
  const stop = /gx-since=(\d+)/.exec(request.argv.join(" "))?.[1] ?? /> (\d+)\) or abort|> (\d+) or abort|seconds=(\d+)/.exec(request.argv.join(" "))?.slice(1).find(Boolean);
  const skips = Number(request.argv[request.argv.indexOf("-T") + 1]) || Infinity;
  const range = request.argv.includes("--range") ? Number(request.argv[request.argv.indexOf("--range") + 1]!.split("-")[1]) : Infinity;
  let facts: Facts & { missed: Missed[] } = { ...(request.before ?? {}), missed: [...(request.before?.missed ?? [])] };
  delete facts.ended;
  delete facts.ends;
  const place = facts.cursor ? facts : order?.role === "rest" ? order : null;
  const over = new Set(order && order.role !== "post" ? order.over : []);
  let failures = 0;
  let lost = 0;
  let isBroken = false;
  let isFrozen = false;
  let isUnsure = false;
  let isEmpty = true;
  let had = order?.role === "rest" || (order?.role === "news" && order.had) || facts.low !== undefined;
  if (!facts.cursor) delete facts.low;
  let asked = 0;
  let streak: { count: number; facts: typeof facts } | null = null;
  let old: typeof facts | null = null;
  const met = new Set<string>();
  let trying: string | null = null;
  const settle = () => {
    if (trying && !isFrozen) {
      met.add(trying);
      facts.missed = facts.missed.filter(({ url: address }) => address !== trying);
    }
    trying = null;
  };
  const say = () => {
    if (old && !facts.cursor && !facts.ended && !facts.ends) return;
    facts.missed = [...facts.missed, ...(old?.missed ?? []).filter((missed) => !met.has(missed.url) && facts.missed.every((entry) => entry.url !== missed.url))];
    old = null;
    if (order) request.onFacts(JSON.parse(JSON.stringify(facts)) as Facts);
  };
  const spend = () => {
    if (left.count-- <= 0) throw new Cut();
    request.onClock?.(request.now - request.siteNow);
  };

  const isAhead = ({ point }: Listed) => BY_DATE.has(site) && Number(point) * 1000 > request.siteNow;
  const isApart = (post: Listed) => post.id === pinned || isAhead(post);
  let lowest: string | null = null;
  /** A date can be later than those of the posts above it. */
  const whereOf = (post: Listed) => {
    const above = lowest ?? (isAhead(post) ? String(Math.floor(request.siteNow / 1000)) : post.point);
    return BigInt(above) < BigInt(post.point) ? above : post.point;
  };

  const take = (post: Listed) => {
    for (const { kind, entry } of post.files) {
      if (!wants(kind)) continue;
      if (seen++ === range) return false;
      if (archive.has(entry)) {
        streak = null;
        request.onSkipped?.();
        if (++inRow >= skips) return false;
        continue;
      }
      inRow = 0;
      spend();
      if (!broken.has(entry) && !request.gone.has(entry)) {
        archive.add(entry);
        request.onSaved(entry);
        streak = null;
        continue;
      }
      failures++;
      if (request.gone.has(entry) && !broken.has(entry)) lost++;
      trying = null;
      if (isFrozen || order?.role === "post") continue;
      streak ??= { count: 0, facts: JSON.parse(JSON.stringify(facts)) as typeof facts };
      if (++streak.count > ALL_FAIL) {
        facts = streak.facts;
        isFrozen = true;
      } else if (!over.has(addressOf(site, post)) && facts.missed.every((missed) => missed.url !== addressOf(site, post))) facts.missed.push({ at: whereOf(post), url: addressOf(site, post) });
      say();
    }
    return true;
  };
  let [seen, inRow] = [0, 0];

  const down = (from: { cursor: string; seen: string } | null): void => {
    let first = 0;
    if (from) {
      first = posts.findIndex((post) => placeOf(post) === from.cursor);
      // A post that begins a page can be gone by now; the site goes on with the one after it.
      if (first < 0) first = posts.findIndex((post) => BigInt(placeOf(post)) < BigInt(from.cursor));
      if (request.places === "nothing" || first < 0) throw new Lost();
      if (request.places === "top") first = 0;
      if (request.places === "below") first += 2 * page;
    }
    let isListed = false;
    lowest = null;
    let before = from?.cursor ?? null;
    for (let at = first; ; at += page) {
      spend();
      request.onPage();
      if (request.fault?.how === "empty" && asked++ === request.fault.at) {
        settle();
        isUnsure = true;
        if (from && !isListed) throw new Lost();
        return;
      }
      for (const post of posts.slice(at, at + page)) {
        if (from && !isListed && !isApart(post) && BigInt(post.point) < BigInt(from.seen)) throw new Lost();
        settle();
        trying = addressOf(site, post);
        isEmpty = false;
        if (!isApart(post)) {
          isListed = true;
          lowest = lowest !== null && BigInt(lowest) < BigInt(post.point) ? lowest : post.point;
        }
        if (!isFrozen && !isApart(post)) {
          if (!from || facts.top === undefined) facts.top = facts.top !== undefined && BigInt(facts.top) > BigInt(post.point) ? facts.top : post.point;
          facts.low = facts.low !== undefined && BigInt(facts.low) < BigInt(post.point) ? facts.low : post.point;
          if (!had) {
            had = true;
            say();
          }
        }
        if (stop !== undefined && post.id !== pinned && BigInt(post.point) <= BigInt(stop)) {
          trying = null;
          return;
        }
        if (!take(post)) return;
      }
      settle();
      const next = posts[at + page] && placeOf(posts[at + page]!);
      if (next === undefined) {
        if (from && !isListed) throw new Lost();
        isUnsure = ENDS_EMPTY.has(site);
        return;
      }
      if (CONTINUES.has(site) && before && lowest && !isFrozen) {
        facts.cursor = before;
        facts.seen = lowest;
        say();
      }
      before = next;
    }
  };

  try {
    if (order?.role === "post" || /\/(status|video|p|post|comments)\//.test(url)) {
      const post = posts.find((entry) => addressOf(site, entry) === url || (site === "x" && url.endsWith(`/status/${entry.point}`)));
      if (post) {
        spend();
        take(post);
      }
      if (order?.role === "post") {
        const isBad = !post || failures > 0;
        request.onFacts({ missed: isBad ? [{ at: order.at, url: order.url }] : [], ended: true, day: Math.floor(request.siteNow / 86_400_000), ...(!post || (lost > 0 && lost === failures) ? { gone: true } : {}) });
        return isBad ? FAILED_FILES : 0;
      }
    } else {
      try {
        down(place?.cursor !== undefined && CONTINUES.has(site) ? { cursor: place.cursor, seen: place.seen! } : null);
      } catch (error) {
        if (!(error instanceof Lost)) throw error;
        isUnsure = false;
        asked = 0;
        if (facts.cursor) [old, facts] = [facts, { missed: [] }];
        down(null);
      }
    }
  } catch (error) {
    if (!(error instanceof Cut)) throw error;
    if (request.isStop) return "stopped";
    isBroken = true;
  }
  if (order?.role === "post") {
    request.onFacts({ missed: [{ at: order.at, url: order.url }], ended: true, day: Math.floor(request.siteNow / 86_400_000) });
    return FAILED_FILES;
  }
  const code = isBroken || failures > 0 ? 4 : 0;
  if (!order) return code;
  if (!isBroken) settle();
  if (!isBroken && !isFrozen) {
    const stop = order.role === "news" ? order.stop : order.to;
    const limit = stop && String(BigInt(stop) + BigInt(order.slack ?? 0));
    const floor = (order.role === "news" && order.floor) || "0";
    const isShort = limit !== undefined ? [limit, floor].every((point) => facts.low === undefined || BigInt(facts.low) > BigInt(point)) : had && isEmpty && facts.low === undefined;
    if (old && facts.low === undefined) [facts, old] = [old, null];
    if (isShort || (isUnsure && limit === undefined)) {
      const hour = Math.floor(request.siteNow / 3_600_000);
      const at = facts.low ?? "0";
      // An end further up is no news: an account can let go of its oldest posts all the time.
      const seen = order.ends && (at === "0" || (order.ends.at !== "0" && BigInt(at) >= BigInt(order.ends.at))) ? order.ends : null;
      facts.ends = seen && hour - seen.hour < 20 ? { ...seen, at } : { at, hour, looks: (seen?.looks ?? 0) + 1 };
      if (facts.ends.looks < SURE_AFTER) {
        say();
        return isShort ? 1 : code ? FAILED_FILES : 0;
      }
    }
    facts.ended = true;
  }
  say();
  return isBroken || isFrozen ? code : code ? FAILED_FILES : 0;
};

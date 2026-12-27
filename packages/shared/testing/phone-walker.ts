/** gallery-dl and `grabberx_walk.py` as `phone-world.ts` needs them, in a few lines: fast enough for thousands of histories. */
import type { Facts, Missed, Order } from "../src/lib/phone-walk";

export interface Listed {
  /** What the site's order goes by, and what the post's address ends with. */
  point: string;
  id: string;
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
  page: number;
  archive: Set<string>;
  broken: ReadonlySet<string>;
  /** Files the site says it doesn't have. */
  gone: ReadonlySet<string>;
  /** Unix milliseconds. */
  now: number;
  places: "good" | "nothing" | "top" | "below";
  /** Files and pages it may still ask for. */
  left: { count: number };
  /** Whether it is stopped then, or the site refuses to go on. */
  isStop: boolean;
  onPage(): void;
  onSaved(entry: string): void;
  onFacts(facts: Facts): void;
}

/** `Engine.FILES`. */
export const FAILED_FILES = -4;
/** gallery-dl's exit code, or that it was stopped. */
export type Walker = (request: WalkRequest) => Promise<number | "stopped"> | number | "stopped";

const CONTINUES = new Set(["x", "instagram"]);
const ALL_FAIL = 20;

/** The address of a post, which only has to end like the site's own. */
export const addressOf = (site: string, { point, id }: Listed): string =>
  site === "x" ? `https://x.com/i/status/${point}` : site === "tiktok" ? `https://www.tiktok.com/@alice/video/${point}` : site === "instagram" ? `https://www.instagram.com/p/${id}/` : site === "bluesky" ? `https://bsky.app/profile/did:plc:alice/post/${id}` : `https://www.reddit.com/comments/${id}`;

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
  const place = facts.cursor ? facts : order?.role === "rest" ? order : null;
  const over = new Set(order && order.role !== "post" ? order.over : []);
  let failures = 0;
  let lost = 0;
  let isBroken = false;
  let isFrozen = false;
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
    if (old && !facts.cursor && !facts.ended) return;
    facts.missed = [...facts.missed, ...(old?.missed ?? []).filter((missed) => !met.has(missed.url) && facts.missed.every((entry) => entry.url !== missed.url))];
    old = null;
    if (order) request.onFacts(JSON.parse(JSON.stringify(facts)) as Facts);
  };
  const spend = () => {
    if (left.count-- <= 0) throw new Cut();
  };

  const take = (post: Listed) => {
    for (const { kind, entry } of post.files) {
      if (!wants(kind)) continue;
      if (seen++ === range) return false;
      if (archive.has(entry)) {
        streak = null;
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
      } else if (!over.has(addressOf(site, post)) && facts.missed.every((missed) => missed.url !== addressOf(site, post))) facts.missed.push({ at: post.point, url: addressOf(site, post) });
      say();
    }
    return true;
  };
  let [seen, inRow] = [0, 0];

  const down = (from: { cursor: string; seen: string } | null): void => {
    let first = 0;
    if (from) {
      first = posts.findIndex(({ point }) => point === from.cursor);
      // A post that begins a page can be gone by now; the site goes on with the one after it.
      if (first < 0) first = posts.findIndex(({ point }) => BigInt(point) < BigInt(from.cursor));
      if (request.places === "nothing" || first < 0) throw new Lost();
      if (request.places === "top") first = 0;
      if (request.places === "below") first += 2 * page;
    }
    let isListed = false;
    let lowest: string | null = null;
    let before = from?.cursor ?? null;
    for (let at = first; ; at += page) {
      spend();
      request.onPage();
      for (const post of posts.slice(at, at + page)) {
        if (from && !isListed && BigInt(post.point) < BigInt(from.seen)) throw new Lost();
        settle();
        trying = addressOf(site, post);
        if (post.id !== pinned) {
          isListed = true;
          lowest = post.point;
        }
        if (!isFrozen && post.id !== pinned) {
          if (!from || facts.top === undefined) facts.top = facts.top !== undefined && BigInt(facts.top) > BigInt(post.point) ? facts.top : post.point;
          facts.low = facts.low !== undefined && BigInt(facts.low) < BigInt(post.point) ? facts.low : post.point;
        }
        if (stop !== undefined && post.id !== pinned && BigInt(post.point) <= BigInt(stop)) {
          trying = null;
          return;
        }
        if (!take(post)) return;
      }
      settle();
      const next = posts[at + page]?.point;
      if (next === undefined) {
        if (from && !isListed) throw new Lost();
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
        request.onFacts({ missed: isBad ? [{ at: order.at, url: order.url }] : [], ended: true, day: Math.floor(request.now / 86_400_000), ...(!post || (lost > 0 && lost === failures) ? { gone: true } : {}) });
        return isBad ? FAILED_FILES : 0;
      }
    } else {
      try {
        down(place?.cursor !== undefined && CONTINUES.has(site) ? { cursor: place.cursor, seen: place.seen! } : null);
      } catch (error) {
        if (!(error instanceof Lost)) throw error;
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
    request.onFacts({ missed: [{ at: order.at, url: order.url }], ended: true, day: Math.floor(request.now / 86_400_000) });
    return FAILED_FILES;
  }
  const code = isBroken || failures > 0 ? 4 : 0;
  if (!order) return code;
  if (!isBroken) settle();
  if (!isBroken && !isFrozen) facts.ended = true;
  say();
  return isBroken || isFrozen ? code : code ? FAILED_FILES : 0;
};

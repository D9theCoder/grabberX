/** Random values of the kinds both apps pass around, for the property tests. */
import { fc } from "./property";
import type { GalleryItem } from "../src/lib/gallery";
import { CONTENT } from "../src/lib/spec";
import type { Advanced, JobSpec, Run, SiteId } from "../src/lib/spec";
import { contentFor, withContent } from "../src/lib/stories";

/** What the user may type as an account, by site. */
export const HANDLES: Record<Exclude<SiteId, "url">, RegExp> = {
  x: /^[A-Za-z0-9_]{1,15}$/,
  instagram: /^[A-Za-z0-9_][A-Za-z0-9._]{0,29}$/,
  tiktok: /^[A-Za-z0-9_][A-Za-z0-9._]{0,23}$/,
  bluesky: /^[a-z0-9-]{1,20}\.(bsky\.social|example\.com)$/,
  pixiv: /^\d{1,12}$/,
  reddit: /^[A-Za-z0-9_-]{1,20}$/,
};

export const namedSite = fc.constantFrom<Exclude<SiteId, "url">>("x", "instagram", "tiktok", "bluesky", "pixiv", "reddit");

export const profile = namedSite.chain((site) =>
  fc.record({ site: fc.constant(site), account: fc.stringMatching(HANDLES[site]) }),
);

/** A page of a website grabberX has no rules for. */
export const pageUrl = fc
  .tuple(fc.stringMatching(/^[a-z]{3,10}$/), fc.array(fc.stringMatching(/^[A-Za-z0-9_-]{1,12}$/), { minLength: 1, maxLength: 3 }), fc.constantFrom("", "?id=7", "#top"))
  .map(([name, path, end]) => `https://${name}.example/${path.join("/")}${end}`);

export const isoDay = fc
  .date({ min: new Date("2006-01-01T00:00:00Z"), max: new Date("2099-12-30T00:00:00Z"), noInvalidDate: true })
  .map((date) => date.toISOString().slice(0, 10));

const maybe = <T>(arbitrary: fc.Arbitrary<T>) => fc.option(arbitrary, { nil: undefined, freq: 3 });
const defined = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;

export const advanced: fc.Arbitrary<Advanced> = fc
  .record({
    imageSize: fc.constantFrom<Advanced["imageSize"]>("orig", "large", "medium"),
    sleepRequest: maybe(fc.integer({ min: 0, max: 600 })),
    retries: maybe(fc.integer({ min: 0, max: 20 })),
    limitRate: maybe(fc.constantFrom("200k", "5M")),
    abortAfterSkipped: maybe(fc.integer({ min: 1, max: 1000 })),
    sincePostId: maybe(fc.stringMatching(/^[1-9]\d{4,18}$/)),
    sinceTime: maybe(fc.stringMatching(/^1\d{9}$/)),
    range: maybe(fc.integer({ min: 1, max: 100_000 })),
    parallel: maybe(fc.integer({ min: 1, max: 128 })),
    retweets: fc.boolean(),
    replies: fc.boolean(),
    writeMetadata: fc.boolean(),
    noSkip: fc.boolean(),
    cookies: fc.record({ browser: fc.constantFrom<Advanced["cookies"]["browser"]>("firefox", "chrome", "edge", "none") }),
    proxy: maybe(fc.constantFrom("http://127.0.0.1:8080", "socks5://user:p%40ss@10.0.0.1:1080")),
  })
  .map(defined);

export const layout: fc.Arbitrary<JobSpec["layout"]> = fc.oneof(
  fc.record({ kind: fc.constantFrom("byType" as const, "byTypeYear" as const, "byMonth" as const, "flat" as const) }),
  fc.record({ kind: fc.constant("custom" as const), template: fc.array(fc.constantFrom("{date:%Y}", "Set A", "{subcategory}"), { minLength: 1, maxLength: 3 }) }),
);

/** Any download the form can ask for. */
export const jobSpec: fc.Arbitrary<JobSpec> = fc
  .record({
    target: fc.oneof(profile, pageUrl.map((account) => ({ site: "url" as const, account }))),
    folder: maybe(fc.stringMatching(/^[A-Za-z0-9_-]{1,20}$/)),
    media: fc.constantFrom<JobSpec["media"]>("images", "videos", "all"),
    content: fc.subarray([...CONTENT], { minLength: 1 }),
    dates: maybe(fc.tuple(isoDay, isoDay)),
    layout,
    simulate: fc.boolean(),
    advanced,
  })
  .map(({ target, dates, content, ...rest }) => {
    const [dateFrom, dateTo] = dates ? [...dates].sort() : [];
    return withContent(defined({ ...target, ...rest, dateFrom, dateTo }), contentFor(target.site, content));
  });

export const runStatus = fc.constantFrom<Run["status"]>("queued", "running", "stopping", "done", "failed", "stopped", "interrupted");

const FIRST_TWEET = BigInt("1100000000000000000");

/** Files of an X account: several to a post, from a few months, with names that carry the post's id. */
export const galleryItems = (max = 40): fc.Arbitrary<GalleryItem[]> =>
  fc
    .uniqueArray(fc.record({ post: fc.integer({ min: 0, max: 14 }), part: fc.integer({ min: 1, max: 5 }), video: fc.boolean(), size: fc.integer({ min: 1, max: 9e6 }), added: fc.integer({ min: 1, max: 1000 }) }), {
      selector: ({ post, part }) => `${post}_${part}`,
      maxLength: max,
      // As long as asked for: by itself fast-check rarely goes past ten.
      size: "max",
    })
    .map((files) =>
      files.map(({ post, part, video, size, added }) => {
        // Nine days to a post, as the bits of an id count time.
        const id = FIRST_TWEET + (BigInt(post) * BigInt(9 * 86_400_000) << BigInt(22));
        const name = `${id}_${part}.${video ? "mp4" : "jpg"}`;
        return { path: `${video ? "Video" : "Image"}/${name}`, name, size, mtimeMs: added, addedAt: added, kind: video ? ("video" as const) : ("image" as const) };
      }),
    );

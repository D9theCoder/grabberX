import { describe, expect, it } from "vitest";
import { needsArchive, phoneJob, phoneSteps, phoneUpdateSpec } from "./phone-downloads";
import type { PhoneJobSteps, PhoneKnown, PhoneRunBefore } from "./phone-downloads";
import type { Facts, Order, Walk } from "./phone-walk";
import { createDefaultSpec } from "./spec";
import type { JobSpec } from "./spec";
import { checkpointFromIso, cutoffOf } from "./twitter-id";

const base: JobSpec = { ...createDefaultSpec({ defaultMedia: "all", cookies: { browser: "firefox" } }), account: "alice" };
const spec = (over: Partial<JobSpec> = {}, advanced: Partial<JobSpec["advanced"]> = {}): JobSpec => ({
  ...base,
  ...over,
  advanced: { ...base.advanced, ...advanced },
});
const dirs = { root: "/data/library", archives: "/data/archives", parts: "/data/parts" };

describe("phoneSteps", () => {
  it("writes to the phone, with its own archive and parts folder and no browser's cookies", () => {
    const [argv] = phoneSteps(spec({}, { writeMetadata: true, parallel: 3 }), dirs);
    const after = (flag: string) => argv![argv!.indexOf(flag) + 1];
    expect(after("-d")).toBe("/data/library");
    expect(after("--download-archive")).toBe("/data/archives/alice.sqlite3");
    expect(argv).toContain('downloader.part-directory="/data/parts"');
    expect(argv).toContain("path-restrict=windows");
    expect(argv).not.toContain("--cookies-from-browser");
    expect(argv).not.toContain("--write-metadata");
    expect(argv!.at(-1)).toMatch(/^https:\/\/x\.com\/alice/);
  });
});

const run = (over: Partial<PhoneRunBefore> = {}): PhoneRunBefore => ({ spec: spec(), status: "done", saved: 3, synced: false, ...over });

describe("phoneUpdateSpec", () => {
  const plan = spec({}, { abortAfterSkipped: 20, sincePostId: "100", proxy: "http://127.0.0.1:8080" });

  it("takes a whole account, and not the newest ten, one post, a few days or a preview its last download was of", () => {
    expect(phoneUpdateSpec(null, [])).toBeNull();
    const first = spec({ dateFrom: "2026-01-01" }, { range: 10, sincePostId: "5", abortAfterSkipped: 20 });
    const update = phoneUpdateSpec(null, [run({ spec: first })])!;
    expect(update).toMatchObject({ account: "alice", simulate: false });
    expect(update).not.toHaveProperty("dateFrom");
    expect(Object.keys(update.advanced)).not.toEqual(expect.arrayContaining(["range"]));
    expect(cutoffOf(update)).toBeUndefined();
    expect(phoneUpdateSpec(plan, [run({ spec: spec({ simulate: true }) })])!.simulate).toBe(false);
    const link = spec({ site: "url", account: "https://x.com/alice/status/5" });
    expect(phoneUpdateSpec(null, [run({ spec: link })])).toBeNull();
  });

  it("leaves out an address on the PC's own network", () => {
    expect(phoneUpdateSpec(plan, [])!.advanced).not.toHaveProperty("proxy");
  });

  it("goes on with the stories an account's downloads took, which say nothing about its posts", () => {
    const own = (content?: JobSpec["content"]) => run({ spec: spec({ site: "instagram", ...(content ? { content } : {}) }) });
    const update = (runs: PhoneRunBefore[]) => phoneUpdateSpec(null, runs)!;
    expect(update([own()]).content).toBeUndefined();
    expect(update([own(["stories"]), own()])).toMatchObject({ content: ["stories", "posts"] });
    // Turned off in a later download of the posts, as on the PC.
    expect(update([own(), own(["stories"]), own(["stories", "posts"])]).content).toBeUndefined();
    expect(update([own(["stories"])])).toMatchObject({ content: ["stories"] });
    expect(update([own(["highlights"])])).toMatchObject({ content: ["highlights"] });
    expect(update([own(["stories"]), own(["highlights"])])).toMatchObject({ content: ["stories", "highlights"] });
  });
});

describe("phoneJob", () => {
  const id = (at: string) => checkpointFromIso("x", at, 0)!;
  const [older, newest, later] = [id("2026-01-01T00:00:00Z"), id("2026-01-05T00:00:00Z"), id("2026-01-09T00:00:00Z")];
  const nothing: PhoneKnown = { plan: null, onPc: false, runs: [], walks: [] };
  const whole = run({ startedAt: Date.parse("2026-01-06T00:00:00Z") });
  const entries = [`twitter${older}_0_1`, `twitter${newest}_0_1`];
  const orders = ({ steps }: PhoneJobSteps) => steps.map((argv) => (argv[0] === "--grabberx" ? (JSON.parse(argv[1]!) as Order) : null));
  const update = (of: JobSpec, known: Partial<PhoneKnown>) => phoneJob(of, dirs, { ...nothing, ...known }, true);
  const walkOf = (of: JobSpec, facts: Facts[], known: Partial<PhoneKnown> = {}): Walk => ({ ...update(of, known).walk!, facts });

  it("stops at the newest post the phone has, and not after so many files that are here", () => {
    const job = update(spec(), { runs: [whole], entries });
    expect(orders(job)).toEqual([{ role: "news", site: "x", stop: newest }]);
    expect(job.steps[0]).not.toContain("-T");
    expect(job.steps[0]!.join(" ")).toContain(`> ${newest} or abort()`);
    expect(job.spec.advanced).toMatchObject({ sincePostId: newest });
  });

  it("only believes the archive's newest file as far as the last whole download goes back", () => {
    const early = run({ startedAt: Date.parse("2026-01-03T00:00:00Z") });
    const [order] = orders(update(spec(), { runs: [early], entries }));
    expect(BigInt((order as { stop: string }).stop)).toBeLessThan(BigInt(id("2026-01-03T00:00:00Z")));
  });

  it("reads a TikTok account once more where an older version passed over posts and said that all was well", () => {
    const tiktok = spec({ site: "tiktok" });
    const known = (failed: number) => ({ runs: [run({ spec: tiktok, startedAt: whole.startedAt, failed })], entries: ["tiktok7450000000000000001_0_"] });
    expect(orders(update(tiktok, known(0)))[0]).toMatchObject({ stop: "7450000000000000001" });
    expect(orders(update(tiktok, known(2)))).toEqual([{ role: "news", site: "tiktok", had: true }]);
    // From then on the phone knows by itself.
    const walk = walkOf(tiktok, [{ top: "7450000000000000001", low: "7450000000000000001", ended: true }], known(2));
    expect(orders(update(tiktok, { ...known(2), walks: [walk] }))[0]).toMatchObject({ stop: "7450000000000000001" });
  });

  it("reads an account of a site that goes by time once more, where only the phone's clock says how far it is here", () => {
    expect(orders(update(spec({ site: "bluesky" }), { runs: [run({ spec: spec({ site: "bluesky" }), startedAt: whole.startedAt })] }))).toEqual([{ role: "news", site: "bluesky", slack: 172_800, had: true }]);
  });

  it("looks at the end of a list again a day later, and beside a PC that took it for the end", () => {
    const now = Date.parse("2026-01-10T12:00:00Z");
    const hour = Math.floor(now / 3_600_000);
    const walk = walkOf(spec(), [{ top: newest, low: older, cursor: "c", seen: older, ends: { at: older, hour, looks: 1 } }]);
    const next = (at: number, known: Partial<PhoneKnown> = {}) => orders(phoneJob(spec(), dirs, { ...nothing, walks: [walk], ...known }, true, at));
    const look = { role: "rest", site: "x", cursor: "c", seen: older, ends: { at: older, hour, looks: 1 } };
    expect(next(now + 19 * 3_600_000)).toEqual([{ role: "news", site: "x", stop: newest }]);
    expect(next(now + 86_400_000)).toEqual([{ role: "news", site: "x", stop: newest }, look]);
    expect(next(now + 86_400_000, { onPc: true, plan: spec({}, { sincePostId: newest }) })).toEqual([{ role: "news", site: "x", stop: newest }, look]);
  });

  it("reads everything where nothing says how far the phone is complete, and asks for the archive only where it does", () => {
    const cut = run({ status: "failed" });
    for (const runs of [[], [cut], [cut, whole]]) {
      expect(orders(update(spec(), { runs, entries }))).toEqual([{ role: "news", site: "x", ...(runs.length > 0 ? { had: true } : {}) }]);
      expect(needsArchive(spec(), { ...nothing, runs })).toBe(false);
    }
    expect(needsArchive(spec(), { ...nothing, runs: [whole] })).toBe(true);
    expect(needsArchive(spec(), { ...nothing, runs: [whole], onPc: true })).toBe(false);
    expect(needsArchive(spec({ site: "reddit" }), { ...nothing, runs: [whole] })).toBe(false);
  });

  it("goes on with what a cut-off download left, and asks again for a post whose file is missing", () => {
    const url = `https://x.com/i/status/${newest}`;
    const first = walkOf(spec(), [{ top: newest, low: older, cursor: "c1", seen: older, missed: [{ at: newest, url }] }]);
    const job = update(spec(), { walks: [first] });
    expect(orders(job)).toEqual([
      { role: "news", site: "x", stop: newest },
      { role: "rest", site: "x", cursor: "c1", seen: older },
      { role: "post", site: "x", at: newest, url },
    ]);
    expect(job.steps[2]!.at(-1)).toContain(newest);
    // For the PC nothing is sure yet, so it isn't told of a point.
    expect(cutoffOf(job.spec)).toBeUndefined();
  });

  it("takes the PC's point only for what the PC takes itself", () => {
    const plan = (media: JobSpec["media"]) => spec({ media }, { sincePostId: later });
    const known = { onPc: true, runs: [], walks: [] };
    expect(orders(update(spec(), { ...known, plan: plan("all") }))).toEqual([{ role: "news", site: "x", stop: later }]);
    expect(orders(update(spec({ media: "videos" }), { ...known, plan: plan("all") }))).toEqual([{ role: "news", site: "x", stop: later }]);
    // Photos alone until now: every older video is still to come.
    expect(orders(update(spec(), { ...known, plan: plan("images") }))).toEqual([{ role: "news", site: "x", had: true }]);
  });

  it("asks for all older videos once an account of photos is to have videos as well", () => {
    const photos = walkOf(spec({ media: "images" }), [{ top: newest, low: older, ended: true, missed: [] }]);
    expect(orders(update(spec({ media: "images" }), { walks: [photos] }))).toEqual([{ role: "news", site: "x", stop: newest }]);
    expect(orders(update(spec(), { walks: [photos] }))).toEqual([{ role: "news", site: "x" }]);
  });

  it("knows an account with a first day complete once its list was read down to that day", () => {
    const of = spec({ dateFrom: "2026-01-01" }, { sincePostId: later });
    const known = { onPc: true, plan: { ...of, advanced: { ...of.advanced, sincePostId: undefined } } };
    const [order] = orders(update(of, known));
    expect(order).toMatchObject({ role: "news", floor: id("2026-01-01T00:00:00Z") });
    const read = walkOf(of, [{ top: newest, low: older, ended: true, missed: [] }], known);
    expect(orders(update(of, { ...known, walks: [read] }))).toMatchObject([{ role: "news", stop: newest }]);
  });

  it("reads all of an account when it is asked to, whatever is here, and a few days or the newest ten as they are", () => {
    const known = { ...nothing, walks: [walkOf(spec(), [{ top: newest, low: older, ended: true, missed: [] }])] };
    expect(orders(phoneJob(spec(), dirs, known))).toEqual([{ role: "news", site: "x", had: true }]);
    expect(orders(phoneJob(spec({}, { abortAfterSkipped: 20 }), dirs, known))).toEqual([{ role: "news", site: "x", stop: newest }]);
    for (const some of [spec({ dateFrom: "2026-01-01" }), spec({}, { range: 10 }), spec({ postId: "5" })]) {
      expect(orders(phoneJob(some, dirs, known)).every((order) => order === null)).toBe(true);
    }
  });

  it("stops at files that are here only on a site in no known order, and there only with nothing missing", () => {
    const link = spec({ site: "url", account: "https://example.com/gallery" });
    const stops = (runs: PhoneRunBefore[], plan: JobSpec | null = null) => {
      const { spec: of, walk, steps } = update(link, { runs, plan, onPc: plan !== null });
      expect(walk).toBeNull();
      expect(steps.some((argv) => argv.includes("-T"))).toBe(of.advanced.abortAfterSkipped !== undefined);
      return of.advanced.abortAfterSkipped;
    };
    const own = run({ spec: link });
    expect(stops([])).toBeUndefined();
    expect(stops([own])).toBe(20);
    expect(stops([run({ spec: link, status: "stopped" }), own])).toBeUndefined();
    const plan = { ...link, advanced: { ...link.advanced, abortAfterSkipped: 20 } };
    expect(stops([], plan)).toBe(20);
    expect(stops([], link)).toBeUndefined();
    expect(stops([run({ spec: link, status: "stopped" })], plan)).toBeUndefined();
    // The PC heard of it, so its plan counts it.
    expect(stops([run({ spec: link, status: "stopped", synced: true })], plan)).toBe(20);
  });
});

import { describe, expect, it } from "vitest";
import type { Advanced, JobSpec, LibraryEntry, Run } from "@grabberx/shared/lib/spec";
import { CAUGHT_UP_AFTER } from "@/lib/folder-source";
import { buildUpdateSpec, enrichLibraryEntry, resolveLayout } from "@/lib/update-spec";
import { jobSpec, runOf as run, settingsOf } from "@/test/kit";

const SETTINGS = settingsOf({ cookies: { browser: "firefox", profile: "a1b2c3d4.default-release" } });
const ENTRY: LibraryEntry = { folder: "username", layout: "byType" };
const spec = (overrides: Partial<JobSpec> = {}, advanced: Partial<Advanced> = {}) =>
  jobSpec(overrides, { replies: true, ...advanced });
const saved = (n: number, more: Partial<Run["counts"]> = {}) => ({ saved: n, skipped: 0, failed: 0, ...more });
const at = (day: string) => `2026-11-${day}T09-00-00_username`;

function plan(runs: Run[], folder = "username", entry: LibraryEntry = { folder, layout: "byType" }, extra = {}) {
  const result = buildUpdateSpec(folder, entry, runs, SETTINGS, extra);
  if (!result.ok) throw new Error(`expected ok, got: ${result.error}`);
  return result.data;
}

describe("resolveLayout", () => {
  it("takes the latest real run's layout over what is on disk", () => {
    const runs = [
      run(at("01"), spec({ layout: { kind: "flat" } })),
      run(at("03"), spec({ layout: { kind: "byMonth" } }), { status: "failed" }),
      run(at("04"), spec({ layout: { kind: "byTypeYear" }, simulate: true })),
      run("2026-11-05T09-00-00_other", spec({ account: "other", layout: { kind: "flat" } })),
    ];
    expect(resolveLayout("username", runs, { kind: "byType" })).toEqual({ kind: "byMonth" });
  });

  it("goes by when runs started, as the local time in an id can go back an hour", () => {
    const runs = [
      run("2026-11-01T01-50-00_username", spec({ layout: { kind: "flat" } }), { startedAt: "2026-11-01T05:50:00.000Z" }),
      run("2026-11-01T01-10-00_username", spec({ layout: { kind: "byMonth" } }), { startedAt: "2026-11-01T06:10:00.000Z" }),
    ];
    expect(resolveLayout("username", runs, null)).toEqual({ kind: "byMonth" });
  });

  it("keeps a custom template", () => {
    const layout = { kind: "custom" as const, template: ["{date:%Y}", "{author[name]}"] };
    expect(resolveLayout("username", [run(at("01"), spec({ layout }))], { kind: "flat" })).toEqual(layout);
  });

  it("falls back to the disk, then to by type", () => {
    const previews = [run(at("01"), spec({ layout: { kind: "flat" }, simulate: true }))];
    expect(resolveLayout("username", previews, { kind: "byTypeYear" })).toEqual({ kind: "byTypeYear" });
    expect(resolveLayout("username", previews, null)).toEqual({ kind: "byType" });
  });
});

const PREFERENCES: Partial<Advanced> = {
  imageSize: "large",
  sleepRequest: 2,
  sleep: 1,
  sleep429: 30,
  retries: 7,
  limitRate: "5M",
  filesizeMin: "10k",
  filesizeMax: "20M",
  retweets: true,
  replies: false,
  writeMetadata: true,
  cookies: { browser: "chrome", profile: "Profile 1" },
  proxy: "http://127.0.0.1:8080",
};
const JOHN: Partial<JobSpec> = {
  site: "instagram",
  account: "john_doe",
  folder: "john_doe",
  media: "videos",
  layout: { kind: "byMonth" },
};

describe("buildUpdateSpec", () => {
  it("keeps the account preferences, drops the one-off parts, and turns off what a partial run can't justify", () => {
    const previous = spec(
      { ...JOHN, dateFrom: "2025-01-01", dateTo: "2025-01-31" },
      { ...PREFERENCES, noSkip: true, abortAfterSkipped: 3, range: 5 },
    );
    const { spec: next, assumedSite } = plan([run("2026-11-10T09-00-00_john_doe", previous)], "john_doe", {
      folder: "john_doe",
      layout: "flat",
    });
    expect(assumedSite).toBeUndefined();
    expect(next).toMatchObject({ ...JOHN, simulate: false, advanced: { ...PREFERENCES, noSkip: false } });
    expect(next).not.toHaveProperty("dateFrom");
    expect(next).not.toHaveProperty("dateTo");
    expect(next.advanced).not.toHaveProperty("range");
    // The previous run was limited to --range 5, so it never reached the older files.
    expect(next.advanced.abortAfterSkipped).toBeUndefined();
  });

  describe("stop when caught up", () => {
    const tip = { tweetId: "2120165612320411776", timelineId: "2120165612320411776" };
    const next = (runs: Run[], archiveTip: object = tip) => plan(runs, "username", ENTRY, { archiveTip }).spec.advanced;

    it.each([
      ["a finished run that walked the whole account", run(at("10"), spec()), CAUGHT_UP_AFTER],
      ["a failed run, which may leave a backlog", run(at("10"), spec({}, { abortAfterSkipped: 3 }), { status: "failed" }), undefined],
      ["a stopped run", run(at("10"), spec({}, { abortAfterSkipped: 3 }), { status: "stopped" }), undefined],
      ["an interrupted run", run(at("10"), spec({}, { abortAfterSkipped: 3 }), { status: "interrupted" }), undefined],
      ["only a preview", run(at("10"), spec({ simulate: true })), undefined],
    ])("after %s", (_name, previous, expected) => {
      expect(plan([previous]).spec.advanced.abortAfterSkipped).toBe(expected);
    });

    it("does not treat a single-post download as a completed account walk", () => {
      const postOnly = run(at("10"), spec({ postId: "1834220145" }));
      const { spec: after } = plan([postOnly]);
      expect([after.postId, after.advanced.abortAfterSkipped]).toEqual([undefined, undefined]);
      expect(enrichLibraryEntry(ENTRY, [postOnly]).upToDate).toBe(false);
    });

    it("attaches sincePostId from archiveTip for X updates and respects retweets", () => {
      const both = { tweetId: "2120165612320411776", timelineId: "2120999999999999999" };
      const own = next([run(at("10"), spec())], both);
      expect([own.sincePostId, own.abortAfterSkipped]).toEqual(["2120165612320411776", CAUGHT_UP_AFTER]);
      expect(next([run(at("10"), spec({}, { retweets: true }))], both).sincePostId).toBe("2120999999999999999");
    });

    it("stays incremental after a failed or stopped update that saved nothing when an earlier run finished done", () => {
      const earlier = run(at("09"), spec(), { counts: saved(500) });
      const stopped = run(at("10"), spec({}, { abortAfterSkipped: 20 }), { status: "stopped", counts: saved(0, { skipped: 21 }) });
      const after = next([stopped, earlier]);
      expect([after.sincePostId, after.abortAfterSkipped]).toEqual([tip.tweetId, CAUGHT_UP_AFTER]);
    });

    it("falls back to the last completed run checkpoint when a newer failed run partially saved files", () => {
      const earlier = run(at("09"), spec(), { newestPostId: "2120000000000000000", counts: saved(500) });
      const partial = run(at("10"), spec(), { status: "failed", counts: saved(12, { failed: 1 }) });
      const after = next([partial, earlier], { tweetId: "2122000000000000000", timelineId: "2122000000000000000" });
      // Must not skip past the tweets whose images saved in Step 1 before Step 2 videos failed.
      expect([after.sincePostId, after.abortAfterSkipped]).toEqual(["2120000000000000000", undefined]);
    });

    it("derives a snowflake floor from startedAt when the last completed run predates newestPostId", () => {
      const earlier = run(at("09"), spec(), { counts: saved(500) });
      const partial = run(at("10"), spec(), { status: "stopped", counts: saved(5) });
      const newer = { tweetId: "2125000000000000000", timelineId: "2125000000000000000" };
      const after = next([partial, earlier], newer);
      expect(BigInt(after.sincePostId!) < BigInt(newer.tweetId)).toBe(true);
      expect(after.abortAfterSkipped).toBeUndefined();
    });

    it("recovers an imported archive whose only grabberX runs were stopped while skipping existing files", () => {
      const first = run("2026-11-12T03-31-40_username", spec({}, { abortAfterSkipped: 20 }), {
        status: "stopped",
        counts: saved(0, { skipped: 21 }),
      });
      const second = run("2026-11-12T08-19-00_username", spec(), { status: "stopped", counts: saved(0, { skipped: 414 }) });
      const imported = { tweetId: "2118299780522877396", timelineId: "2118299780522877396" };
      const after = next([second, first], imported);
      expect([after.sincePostId, after.abortAfterSkipped]).toEqual([imported.tweetId, CAUGHT_UP_AFTER]);
    });

    it("does not trust a prior done run that had narrower media coverage or a date window", () => {
      const imagesOnly = run(at("09"), spec({ media: "images" }));
      const stoppedAll = run(at("10"), spec({ media: "all" }), { status: "stopped", counts: saved(10) });
      for (const runs of [[stoppedAll, imagesOnly], [run(at("10"), spec({ dateFrom: "2026-01-01" }))]]) {
        const after = next(runs);
        expect([after.sincePostId, after.abortAfterSkipped]).toEqual([undefined, undefined]);
      }
    });

    it("drops a stale sincePostId when a full walk is required", () => {
      const partial = run(at("10"), spec({}, { sincePostId: "1999999999999999999" }), {
        status: "failed",
        counts: saved(10, { failed: 1 }),
      });
      expect(next([partial]).sincePostId).toBeUndefined();
    });

    it.each([
      ["Instagram", "username", spec({ site: "instagram" }), "4033139353696657192"],
      ["Fapello", "fapello.com_takomayuyi", spec({ site: "url", account: "https://fapello.com/takomayuyi/" }), "2466"],
    ])("attaches the cutoff for %s", (_site, folder, done, expected) => {
      const archiveTip = { ...tip, instagramId: "4033139353696657192", fapelloId: "2466" };
      const after = plan([run(`2026-11-10T09-00-00_${folder}`, done)], folder, { folder, layout: "byType" }, { archiveTip });
      expect(after.spec.advanced).toMatchObject({ sincePostId: expected, abortAfterSkipped: CAUGHT_UP_AFTER });
    });
  });

  describe("enrichLibraryEntry", () => {
    const done = run("2026-11-20T09-00-00_username", spec(), { endedAt: "2026-11-20T09:05:00.000Z" });

    it("marks an account up to date after an unbounded real run that finished done, until something is active", () => {
      const enriched = enrichLibraryEntry({ ...ENTRY, lastRunAt: "2026-11-10T00:00:00.000Z" }, [done]);
      expect(enriched.upToDate).toBe(true);
      // Uses the newer run end time even when 0 files were written (archive mtime unchanged).
      expect(enriched.lastRunAt).toBe("2026-11-20T09:05:00.000Z");
      const active = run("2026-11-20T10-00-00_username", spec(), { status: "running" });
      expect(enrichLibraryEntry(ENTRY, [done], [active]).upToDate).toBe(false);
      expect(enrichLibraryEntry(ENTRY, []).upToDate).toBe(false);
    });

    it.each<[string, Partial<JobSpec>, Partial<Advanced>, Partial<Run>]>([
      ["stopped", {}, {}, { status: "stopped" }],
      ["failed on a file", {}, {}, { counts: saved(5, { failed: 1 }) }],
      ["ranged", {}, { range: 10 }, {}],
      ["date-windowed", { dateFrom: "2026-01-01" }, {}, {}],
      ["only a preview", { simulate: true }, {}, {}],
    ])("is not up to date when the latest run was %s", (_name, overrides, advanced, more) => {
      expect(enrichLibraryEntry(ENTRY, [run(at("20"), spec(overrides, advanced), more)]).upToDate).toBe(false);
    });

    it("says what is wrong with the account from its latest real run", () => {
      expect(enrichLibraryEntry(ENTRY, [done]).health).toBeUndefined();
      const gone = run(at("21"), spec(), { status: "failed", errorKind: "auth", accountProblem: "private" });
      expect(enrichLibraryEntry(ENTRY, [done, gone]).health).toBe("private");
      const missing = run(at("21"), spec(), { status: "failed", errorKind: "notFound" });
      expect(enrichLibraryEntry(ENTRY, [done, missing]).health).toBe("missing");
      // One post that wasn't found says nothing about the account.
      const post = run(at("21"), spec({ postId: "1" }), { status: "failed", errorKind: "notFound" });
      expect(enrichLibraryEntry(ENTRY, [done, post]).health).toBe("failed");
    });
  });

  it("prefers the newest real run over any preview, whatever order the history arrives in", () => {
    const preview = run(at("10"), spec({ layout: { kind: "byTypeYear" }, simulate: true }));
    const older = run(at("08"), spec({ layout: { kind: "flat" } }));
    const newer = run(at("09"), spec({ layout: { kind: "byMonth" } }));
    const { spec: next } = plan([preview, older, newer]);
    expect([next.layout, next.simulate]).toEqual([{ kind: "byMonth" }, false]);
  });

  it("falls back to a preview run's account and layout when that is all the history there is", () => {
    const folder = "name.bsky.social";
    const preview = spec({ site: "bluesky", account: folder, folder, layout: { kind: "byTypeYear" }, simulate: true }, { range: 3 });
    const { spec: next } = plan([run(`2026-11-10T09-00-00_${folder}`, preview)], folder, { folder, layout: "flat" });
    expect(next).toMatchObject({ site: "bluesky", account: folder, layout: { kind: "byTypeYear" }, simulate: false });
    expect(next.advanced).not.toHaveProperty("range");
  });

  it.each<[string, Partial<JobSpec>, Partial<JobSpec>, NodeJS.Platform]>([
    // Folder names are case-insensitive on Windows only, so the test runs as Windows does wherever it runs.
    ["case-insensitively on Windows, like the queue does", { account: "USERNAME" }, { account: "USERNAME" }, "win32"],
    ["through a folder override", { account: "real_handle", folder: "username" }, { account: "real_handle", folder: "username" }, process.platform],
  ])("matches the run folder %s", (_name, overrides, expected, platform) => {
    const real = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...real, value: platform });
    try {
      const previous = run(at("10"), spec({ layout: { kind: "byMonth" }, ...overrides }));
      expect(plan([previous]).spec).toMatchObject({ ...expected, layout: { kind: "byMonth" } });
    } finally {
      Object.defineProperty(process, "platform", real);
    }
  });

  /** What `settleFolderSources` says of a folder whose archive names X and nothing else is known of. */
  const onlyArchive = (account: string) => ({ from: { sites: ["x" as const], source: { site: "x" as const, account }, guessed: true } });

  it("takes the account from the folder's name where only its archive names the site, with the layout on disk", () => {
    const result = buildUpdateSpec("alice", { folder: "alice", layout: "byTypeYear" }, [], { ...SETTINGS, defaultMedia: "images" }, onlyArchive("alice"));
    expect(result).toMatchObject({
      ok: true,
      data: {
        assumedSite: "x",
        spec: {
          site: "x",
          account: "alice",
          media: "images",
          layout: { kind: "byTypeYear" },
          simulate: false,
          advanced: { noSkip: false, abortAfterSkipped: CAUGHT_UP_AFTER, cookies: SETTINGS.cookies },
        },
      },
    });
  });

  it("falls back to byType when the layout on disk is unknown", () => {
    const result = buildUpdateSpec("alice", { folder: "alice", layout: "unknown" }, [], SETTINGS, onlyArchive("alice"));
    expect(result).toMatchObject({ ok: true, data: { spec: { layout: { kind: "byType" } } } });
  });

  it("asks about a folder nothing is known of, whatever its name looks like", () => {
    for (const options of [undefined, { from: { sites: [], guessed: false } }]) {
      expect(buildUpdateSpec("alice", { folder: "alice", layout: "byType" }, [], SETTINGS, options)).toMatchObject({ ok: false });
    }
  });

  it("refuses a folder it cannot place instead of borrowing another account's spec", () => {
    const other = run("2026-11-10T09-00-00_bob", spec({ account: "bob" }));
    expect(buildUpdateSpec("john.doe", { folder: "john.doe", layout: "byType" }, [other], SETTINGS)).toEqual({
      ok: false,
      error: "grabberX doesn't know which site john.doe came from. Download it once from the Download page first.",
    });
  });
});

describe("runs of one post's link", () => {
  const post = (folder: string) =>
    run(`2026-11-02T09-00-00_${folder}`, spec({ site: "url", account: "https://www.instagram.com/p/abc/", folder }));

  it("are never what an update repeats", () => {
    const runs = [post("username"), run(at("01"), spec({ site: "instagram" }))];
    expect(plan(runs).spec).toMatchObject({ site: "instagram", account: "username" });
    expect(enrichLibraryEntry(ENTRY, runs)).toMatchObject({ site: "instagram", upToDate: false });
  });

  it("leave a folder of posts with nothing to update, read as the site they came from", () => {
    const entry: LibraryEntry = { folder: "instagram_posts", layout: "byType" };
    const runs = [post("instagram_posts")];
    expect(buildUpdateSpec("instagram_posts", entry, runs, SETTINGS)).toEqual({
      ok: false,
      error: "Only single posts are saved in instagram_posts, so there is nothing to update.",
    });
    expect(enrichLibraryEntry(entry, runs).site).toBe("instagram");
  });
});

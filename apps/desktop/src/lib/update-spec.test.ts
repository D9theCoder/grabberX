import { describe, expect, it } from "vitest";
import type { Advanced, JobSpec, LibraryEntry, Run } from "@grabberx/shared/lib/spec";
import { checkpointFromIso } from "@grabberx/shared/lib/twitter-id";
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

describe("a phone's download that went on while the PC did its own", () => {
  const id = (iso: string) => checkpointFromIso("x", iso, 0)!;
  const newest = id("2026-11-20T00:00:00Z");
  const tip = { tweetId: newest, timelineId: newest };
  const base = run(at("10"), spec(), { counts: saved(3), startedAt: "2026-11-10T09:00:00.000Z", newestPostId: id("2026-11-09T00:00:00Z") });
  const late = (endedAt: string) => run(at("05"), spec({}, { range: 3 }), { phone: true, counts: saved(3), startedAt: "2026-11-05T09:00:00.000Z", endedAt });

  it("left files above what is known, so the update looks from where the PC's own one ended", () => {
    expect(plan([base, late("2026-11-06T09:00:00.000Z")], "username", ENTRY, { archiveTip: tip }).spec.advanced.sincePostId).toBe(newest);
    expect(plan([base, late("2026-11-21T09:00:00.000Z")], "username", ENTRY, { archiveTip: tip }).spec.advanced.sincePostId).toBe(base.newestPostId);
    // The same for an older TikTok run that recorded no newestPostId of its own.
    const tiktok = jobSpec({ site: "tiktok" });
    const ttBase = run(at("10"), tiktok, { counts: saved(3), startedAt: "2026-11-10T09:00:00.000Z" });
    const ttNewest = checkpointFromIso("tiktok", "2026-11-20T00:00:00Z", 0)!;
    const ttLate = run(at("05"), jobSpec({ site: "tiktok" }, { range: 3 }), { phone: true, counts: saved(3), startedAt: "2026-11-05T09:00:00.000Z", endedAt: "2026-11-21T09:00:00.000Z" });
    expect(plan([ttBase, ttLate], "username", undefined, { archiveTip: { tiktokId: ttNewest } }).spec.advanced.sincePostId).toBe(checkpointFromIso("tiktok", "2026-11-10T09:00:00.000Z"));
  });
});

describe("a phone's download that met no file at all", () => {
  it("says nothing of the account, and one that met files that were here does", () => {
    const tip = { tweetId: "1900000000000000000", timelineId: "1900000000000000000" };
    const cut = run(at("05"), spec(), { status: "failed", counts: saved(3) });
    const phone = (skipped: number) => run(at("10"), spec(), { phone: true, counts: { ...saved(0), skipped } });
    expect(plan([phone(0), cut], "username", ENTRY, { archiveTip: tip }).spec.advanced.sincePostId).toBeUndefined();
    expect(plan([phone(3), cut], "username", ENTRY, { archiveTip: tip }).spec.advanced.sincePostId).toBe(tip.tweetId);
  });
});

describe("resolveLayout", () => {
  it("takes the latest real run's layout, by when it started, then the one on disk, then by type", () => {
    {
      const runs = [
        run(at("01"), spec({ layout: { kind: "flat" } })),
        run(at("03"), spec({ layout: { kind: "byMonth" } }), { status: "failed" }),
        run(at("04"), spec({ layout: { kind: "byTypeYear" }, simulate: true })),
        run("2026-11-05T09-00-00_other", spec({ account: "other", layout: { kind: "flat" } })),
      ];
      expect(resolveLayout("username", runs, { kind: "byType" })).toEqual({ kind: "byMonth" });
    }

    {
      const runs = [
        run("2026-11-01T01-50-00_username", spec({ layout: { kind: "flat" } }), { startedAt: "2026-11-01T05:50:00.000Z" }),
        run("2026-11-01T01-10-00_username", spec({ layout: { kind: "byMonth" } }), { startedAt: "2026-11-01T06:10:00.000Z" }),
      ];
      expect(resolveLayout("username", runs, null)).toEqual({ kind: "byMonth" });
    }

    const previews = [run(at("01"), spec({ layout: { kind: "flat" }, simulate: true }))];
    expect(resolveLayout("username", previews, { kind: "byTypeYear" })).toEqual({ kind: "byTypeYear" });
    expect(resolveLayout("username", previews, null)).toEqual({ kind: "byType" });
  });
});

describe("buildUpdateSpec", () => {
  describe("stop when caught up", () => {
    const tip = { tweetId: "2120165612320411776", timelineId: "2120165612320411776" };
    const next = (runs: Run[], archiveTip: object = tip) => plan(runs, "username", ENTRY, { archiveTip }).spec.advanced;

    it.each([
      ["a finished run that walked the whole account", run(at("10"), spec()), CAUGHT_UP_AFTER],
      ["a failed run, which may leave a backlog", run(at("10"), spec({}, { abortAfterSkipped: 3 }), { status: "failed" }), undefined],
      ["a stopped run", run(at("10"), spec({}, { abortAfterSkipped: 3 }), { status: "stopped" }), undefined],
      ["only a preview", run(at("10"), spec({ simulate: true })), undefined],
    ])("after %s", (_name, previous, expected) => {
      expect(plan([previous]).spec.advanced.abortAfterSkipped).toBe(expected);
    });

    it("stops at the newest post of the archive, or before the last full run began", () => {
      const both = { tweetId: "2120165612320411776", timelineId: "2120999999999999999" };
      const own = next([run(at("10"), spec())], both);
      expect([own.sincePostId, own.abortAfterSkipped]).toEqual(["2120165612320411776", CAUGHT_UP_AFTER]);
      expect(next([run(at("10"), spec({}, { retweets: true }))], both).sincePostId).toBe("2120999999999999999");

      {
        const earlier = run(at("09"), spec(), { counts: saved(500) });
        const partial = run(at("10"), spec(), { status: "stopped", counts: saved(5) });
        const newer = { tweetId: "2125000000000000000", timelineId: "2125000000000000000" };
        const after = next([partial, earlier], newer);
        expect(BigInt(after.sincePostId!) < BigInt(newer.tweetId)).toBe(true);
        expect(after.abortAfterSkipped).toBeUndefined();
      }

      {
        const first = run("2026-11-12T03-31-40_username", spec({}, { abortAfterSkipped: 20 }), {
          status: "stopped",
          counts: saved(0, { skipped: 21 }),
        });
        const second = run("2026-11-12T08-19-00_username", spec(), { status: "stopped", counts: saved(0, { skipped: 414 }) });
        const imported = { tweetId: "2118299780522877396", timelineId: "2118299780522877396" };
        const after = next([second, first], imported);
        expect([after.sincePostId, after.abortAfterSkipped]).toEqual([imported.tweetId, CAUGHT_UP_AFTER]);
      }
    });

    it("does not trust a prior done run that had narrower media coverage or a date window", () => {
      const imagesOnly = run(at("09"), spec({ media: "images" }));
      const stoppedAll = run(at("10"), spec({ media: "all" }), { status: "stopped", counts: saved(10) });
      for (const runs of [[stoppedAll, imagesOnly], [run(at("10"), spec({ dateFrom: "2026-01-01" }))]]) {
        const after = next(runs);
        expect([after.sincePostId, after.abortAfterSkipped]).toEqual([undefined, undefined]);
      }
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

    it("says when an account is up to date, and what is wrong with it from its latest real run", () => {
      const enriched = enrichLibraryEntry({ ...ENTRY, lastRunAt: "2026-11-10T00:00:00.000Z" }, [done]);
      expect(enriched.upToDate).toBe(true);
      // Uses the newer run end time even when 0 files were written (archive mtime unchanged).
      expect(enriched.lastRunAt).toBe("2026-11-20T09:05:00.000Z");
      const active = run("2026-11-20T10-00-00_username", spec(), { status: "running" });
      expect(enrichLibraryEntry(ENTRY, [done], [active]).upToDate).toBe(false);
      expect(enrichLibraryEntry(ENTRY, []).upToDate).toBe(false);

      expect(enrichLibraryEntry(ENTRY, [done]).health).toBeUndefined();
      const gone = run(at("21"), spec(), { status: "failed", errorKind: "auth", accountProblem: "private" });
      expect(enrichLibraryEntry(ENTRY, [done, gone]).health).toBe("private");
      const missing = run(at("21"), spec(), { status: "failed", errorKind: "notFound" });
      expect(enrichLibraryEntry(ENTRY, [done, missing]).health).toBe("missing");
      // One post that wasn't found says nothing about the account.
      const post = run(at("21"), spec({ postId: "1" }), { status: "failed", errorKind: "notFound" });
      expect(enrichLibraryEntry(ENTRY, [done, post]).health).toBe("failed");
    });

    it.each<[string, Partial<JobSpec>, Partial<Advanced>, Partial<Run>]>([
      ["stopped", {}, {}, { status: "stopped" }],
      ["failed on a file", {}, {}, { counts: saved(5, { failed: 1 }) }],
      ["ranged", {}, { range: 10 }, {}],
      ["date-windowed", { dateFrom: "2026-01-01" }, {}, {}],
    ])("is not up to date when the latest run was %s", (_name, overrides, advanced, more) => {
      expect(enrichLibraryEntry(ENTRY, [run(at("20"), spec(overrides, advanced), more)]).upToDate).toBe(false);
    });
  });

  it("prefers the newest real run over any preview, and falls back to byType for an unknown layout", () => {
    const preview = run(at("10"), spec({ layout: { kind: "byTypeYear" }, simulate: true }));
    const older = run(at("08"), spec({ layout: { kind: "flat" } }));
    const newer = run(at("09"), spec({ layout: { kind: "byMonth" } }));
    const { spec: next } = plan([preview, older, newer]);
    expect([next.layout, next.simulate]).toEqual([{ kind: "byMonth" }, false]);

    const result = buildUpdateSpec("alice", { folder: "alice", layout: "unknown" }, [], SETTINGS, onlyArchive("alice"));
    expect(result).toMatchObject({ ok: true, data: { spec: { layout: { kind: "byType" } } } });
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

  it("takes the account from the folder's name where its archive names the site, and refuses a folder it cannot place", () => {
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

    const other = run("2026-11-10T09-00-00_bob", spec({ account: "bob" }));
    expect(buildUpdateSpec("john.doe", { folder: "john.doe", layout: "byType" }, [other], SETTINGS)).toEqual({
      ok: false,
      error: "grabberX doesn't know which site john.doe came from. Choose Set account… in the album's menu in the Library.",
    });
  });
});

describe("runs of one post's link", () => {
  const post = (folder: string) =>
    run(`2026-11-02T09-00-00_${folder}`, spec({ site: "url", account: "https://www.instagram.com/p/abc/", folder }));

  it("never repeats one post's link, and leaves a folder of posts with nothing to update", () => {
    {
      const runs = [post("username"), run(at("01"), spec({ site: "instagram" }))];
      expect(plan(runs).spec).toMatchObject({ site: "instagram", account: "username" });
      expect(enrichLibraryEntry(ENTRY, runs)).toMatchObject({ site: "instagram", upToDate: false });
    }

    {
      const entry: LibraryEntry = { folder: "instagram_posts", layout: "byType" };
      const runs = [post("instagram_posts")];
      expect(buildUpdateSpec("instagram_posts", entry, runs, SETTINGS)).toEqual({
        ok: false,
        error: "Only single posts are saved in instagram_posts, so there is nothing to update.",
      });
      expect(enrichLibraryEntry(entry, runs).site).toBe("instagram");
    }
  });
});

describe("stories in updates", () => {
  const ig = (content?: JobSpec["content"], more: Partial<JobSpec> = {}) => jobSpec({ site: "instagram", ...(content ? { content } : {}), ...more });
  const update = (runs: Run[], storyUpdates: "account" | "always" | "never" = "account") =>
    buildUpdateSpec("username", ENTRY, runs, { ...SETTINGS, storyUpdates }, {});
  const contentOf = (...args: Parameters<typeof update>) => {
    const result = update(...args);
    return result.ok ? (result.data.spec.content ?? ["posts"]) : result.error;
  };

  it("come along as the account's downloads took them, or as the setting says", () => {
    const posts = run(at("01"), ig());
    const stories = run(at("02"), ig(["stories"]));
    expect(contentOf([posts])).toEqual(["posts"]);
    expect(contentOf([posts], "always")).toEqual(["stories", "posts"]);
    // Downloaded by themselves later: the posts are updated on, with the stories.
    expect(contentOf([stories, posts])).toEqual(["stories", "posts"]);
    expect(contentOf([stories, posts], "never")).toEqual(["posts"]);
    expect(contentOf([stories])).toEqual(["stories"]);
    // Highlights taken by themselves before are not forgotten for a day's stories.
    expect(contentOf([stories, run(at("01"), ig(["highlights"]))])).toEqual(["stories", "highlights"]);
    expect(contentOf([stories], "never")).toMatch(/Only stories are saved/);
    // Turned off in a later download of the posts.
    expect(contentOf([run(at("03"), ig()), stories, posts])).toEqual(["posts"]);
    // X has none.
    expect(contentOf([run(at("01"), jobSpec())], "always")).toEqual(["posts"]);
  });

  it("are the account's own choice again when the setting goes back", () => {
    const after = (own: JobSpec["content"], ...settings: ("always" | "never")[]) => {
      const runs = [run(at("01"), ig(own))];
      for (const setting of settings) {
        const made = update(runs, setting);
        if (made.ok) runs.unshift(run(at(`0${runs.length + 1}`), made.data.spec));
      }
      return contentOf(runs);
    };
    expect(after(["stories", "posts"], "never")).toEqual(["stories", "posts"]);
    expect(after(undefined, "always", "always")).toEqual(["posts"]);
    expect(after(["stories", "posts", "highlights"], "always", "never", "never")).toEqual(["stories", "posts", "highlights"]);
  });

  it("say nothing about how the posts went", () => {
    const failed = run(at("01"), ig(), { status: "failed", errorKind: "rateLimit" });
    const stories = run(at("02"), ig(["stories"]), { counts: saved(4) });
    expect(enrichLibraryEntry(ENTRY, [stories, failed])).toMatchObject({ lastRunFailed: true, upToDate: false });
    const signIn = run(at("02"), ig(["stories", "posts"]), { storyError: "auth" });
    expect(enrichLibraryEntry(ENTRY, [signIn])).toMatchObject({ lastRunFailed: false, health: "storySignIn" });
  });
});

describe("a TikTok download that wasn't sure of the list's end", () => {
  const tiktok = (advanced: Partial<Advanced> = {}) => jobSpec({ site: "tiktok" }, advanced);
  const newest = "7710000000000000001";
  const doubtful = (more: Partial<Run> = {}) => run(at("01"), tiktok(), { counts: saved(45), newestPostId: "0", ...more });
  const cutoff = (runs: Run[]) => plan(runs, "username", undefined, { archiveTip: { tiktokId: newest } }).spec.advanced;

  it("keeps the updates looking below what it saved, whatever Stop when caught up says after it, also from the phone", () => {
    for (const first of [doubtful(), doubtful({ phone: true })]) {
      expect(cutoff([first])).toMatchObject({ sincePostId: "0" });
      expect(cutoff([first])).not.toHaveProperty("abortAfterSkipped");
      for (const counts of [saved(3), saved(0, { skipped: 20 })]) {
        expect(cutoff([run(at("02"), tiktok({ abortAfterSkipped: 20 }), { counts, newestPostId: newest }), first])).toMatchObject({ sincePostId: "0" });
      }
      // One that looked down to the end settles it.
      expect(cutoff([run(at("02"), tiktok({ sincePostId: "0" }), { counts: saved(15), newestPostId: newest }), first])).toMatchObject({ sincePostId: newest });
    }
  });
});

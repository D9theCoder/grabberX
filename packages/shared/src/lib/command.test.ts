import { describe, expect, it } from "vitest";
import { buildCommand, formatCommand, parallelBlock, probeArgv, stepTargetDirs, workerArgv, workerCount } from "./command";
import { DEFAULT_ADVANCED, type Advanced, type JobSpec, type Settings } from "./spec";

const ROOT = "D:/Photos/p/scrapper";
const URL_X = "https://x.com/username/media";
const settings: Pick<Settings, "mediaRoot" | "cookies"> = { mediaRoot: ROOT, cookies: { browser: "firefox" } };

const adv = (patch: Partial<Advanced> = {}): Advanced => ({ ...DEFAULT_ADVANCED, cookies: { browser: "firefox" }, ...patch });

const makeSpec = (overrides: Partial<JobSpec> = {}): JobSpec => ({
  site: "x",
  account: "username",
  media: "images",
  layout: { kind: "byType" },
  simulate: false,
  advanced: adv(),
  ...overrides,
});

/** The reference commands in AGENTS.md, with gallery-dl's own retweets/replies defaults. */
const referenceSpec = (overrides: Partial<JobSpec> = {}) => makeSpec({ advanced: adv({ retweets: false, replies: true }), ...overrides });

const firstArgv = (spec: JobSpec) => buildCommand(spec, settings)[0]!.argv;
const valueAfter = (argv: string[], flag: string) => argv[argv.indexOf(flag) + 1];
const directoryOf = (argv: string[]): string[] => {
  const value = argv.find((token) => token.startsWith("directory="));
  if (!value) throw new Error("no directory option");
  return JSON.parse(value.slice("directory=".length)) as string[];
};

/** The AGENTS.md command for one media type, plus `-d` and `--no-colors`. */
const IMAGES = "'jpg','jpeg','png','webp','gif'";
const VIDEOS = "'mp4','webm','mov','m4v'";
const DIRECTORY = {
  images: ["-o", `directory=["username","Image"]`],
  videos: ["-o", `directory=["username","Video"]`],
  all: ["-o", `directory={"locals().get('extension') in (${VIDEOS})":["username","Video"],"":["username","Image"]}`, "-P", "directory"],
};

const agentsStep = (kind: "images" | "videos" | "all", url = URL_X) => {
  return {
    label: kind,
    argv: [
      "-d", ROOT,
      ...DIRECTORY[kind],
      "-o", "extractor.twitter.videos=true",
      "--filter", `extension in (${{ images: IMAGES, videos: VIDEOS, all: `${IMAGES},${VIDEOS}` }[kind]})`,
      "--download-archive", `${ROOT}/username/archive.sqlite3`,
      "--no-colors",
      "--cookies-from-browser", "firefox",
      url,
    ],
  };
};

describe("buildCommand: the AGENTS.md command shape", () => {
  it.each([
    ["images", ["images"]],
    ["videos", ["videos"]],
    ["all", ["all"]],
  ] as const)("builds media %s", (media, kinds) => {
    expect(buildCommand(referenceSpec({ media }), settings)).toEqual(kinds.map((kind) => agentsStep(kind)));
  });

  it("builds the same commands from the app defaults alone", () => {
    expect(firstArgv(makeSpec())).toEqual(firstArgv(referenceSpec()));
  });

  it("targets a single X post in the account's folders and archive, without an update cutoff", () => {
    const post = "1834220145123456789";
    const spec = referenceSpec({ postId: post, media: "all", advanced: adv({ sincePostId: "1800000000000000000", abortAfterSkipped: 20 }) });
    const url = `https://x.com/username/status/${post}`;
    expect(buildCommand(spec, settings)).toEqual([agentsStep("all", url)]);
  });
});

describe("buildCommand: photos and videos in one pass", () => {
  const labels = (advanced: Partial<Advanced>, overrides: Partial<JobSpec> = {}) =>
    buildCommand(makeSpec({ media: "all", advanced: adv(advanced), ...overrides }), settings).map((step) => step.label);

  it("walks the profile once for a full download and for an update with a cutoff", () => {
    expect(labels({})).toEqual(["all"]);
    expect(labels({ sincePostId: "2120165612320411776", abortAfterSkipped: 20 })).toEqual(["all"]);
    expect(labels({ sinceTime: "1763000000", abortAfterSkipped: 20 }, { site: "bluesky", account: "name.bsky.social" })).toEqual(["all"]);
  });

  it("keeps two passes where a setting counts the files of one kind", () => {
    expect(labels({ range: 50 })).toEqual(["images", "videos"]);
    // 20 held photos in a row must not end a run before the videos that were never saved.
    expect(labels({ abortAfterSkipped: 20 })).toEqual(["images", "videos"]);
  });

  it("asks for one folder where the layout has one for both", () => {
    const { argv } = buildCommand(makeSpec({ media: "all", layout: { kind: "byMonth" } }), settings)[0]!;
    expect(directoryOf(argv)).toEqual(["username", "{date:%Y-%m}"]);
    expect(argv).not.toContain("-P");
  });
});

describe("buildCommand: layout", () => {
  it.each<[JobSpec["layout"], string[], string[]]>([
    [{ kind: "byType" }, ["username", "Image"], ["username", "Video"]],
    [{ kind: "byTypeYear" }, ["username", "Image", "{date:%Y}"], ["username", "Video"]],
    [{ kind: "byMonth" }, ["username", "{date:%Y-%m}"], ["username", "{date:%Y-%m}"]],
    [{ kind: "flat" }, ["username"], ["username"]],
    [{ kind: "custom", template: ["{date:%Y}", "{tweet_id}"] }, ["username", "{date:%Y}", "{tweet_id}"], ["username", "{date:%Y}", "{tweet_id}"]],
  ])("maps %o to a gallery-dl directory", (layout, images, videos) => {
    expect(directoryOf(firstArgv(makeSpec({ layout })))).toEqual(images);
    expect(directoryOf(firstArgv(makeSpec({ layout, media: "videos" })))).toEqual(videos);
  });

  it("uses the folder override for the directory and the archive", () => {
    const argv = firstArgv(makeSpec({ folder: "renamed" }));
    expect(directoryOf(argv)).toEqual(["renamed", "Image"]);
    expect(argv).toContain(`${ROOT}/renamed/archive.sqlite3`);
    expect(argv.at(-1)).toBe(URL_X);
  });

  it.each([
    ["D:\\Photos\\p\\scrapper\\", "D:\\Photos\\p\\scrapper", "D:\\Photos\\p\\scrapper/username/archive.sqlite3"],
    ["D:\\", "D:/", "D:/username/archive.sqlite3"],
    ["/", "/", "/username/archive.sqlite3"],
  ])("trims trailing separators of %j but keeps a root's", (mediaRoot, dashD, archive) => {
    const argv = buildCommand(makeSpec(), { ...settings, mediaRoot })[0]!.argv;
    expect(argv[1]).toBe(dashD);
    expect(argv).toContain(archive);
  });
});

describe("buildCommand: options", () => {
  it("emits every advanced flag in order", () => {
    const spec = makeSpec({
      dateFrom: "2025-01-01",
      dateTo: "2025-12-31",
      simulate: true,
      advanced: {
        imageSize: "large",
        sleepRequest: 2,
        sleep: 1.5,
        sleep429: 30,
        retries: 8,
        limitRate: "2M",
        filesizeMin: "200k",
        filesizeMax: "5M",
        abortAfterSkipped: 20,
        range: 50,
        retweets: true,
        replies: false,
        writeMetadata: true,
        noSkip: true,
        cookies: { browser: "firefox", profile: "prof" },
        proxy: "socks5://127.0.0.1:1080",
      },
    });

    expect(firstArgv(spec)).toEqual([
      ...agentsStep("images").argv.slice(0, 10),
      "-o", 'extractor.twitter.size=["large"]',
      "-o", "extractor.twitter.retweets=true",
      "-o", "extractor.twitter.replies=false",
      "--date-after", "2025-01-01",
      "--date-before", "2026-01-01",
      "--sleep-request", "2",
      "--sleep", "1.5",
      "--sleep-429", "30",
      "-R", "8",
      "--limit-rate", "2M",
      "--filesize-min", "200k",
      "--filesize-max", "5M",
      "-T", "20",
      "--range", "1-50",
      "--write-metadata",
      "--no-skip",
      "--proxy", "socks5://127.0.0.1:1080",
      "--no-colors",
      "--cookies-from-browser", "firefox:prof",
      "--simulate",
      URL_X,
    ]);
  });

  it("omits flags that match the gallery-dl defaults", () => {
    const argv = firstArgv(referenceSpec({ advanced: adv({ retweets: false, replies: true, retries: 4, sleep: 0 }) }));
    for (const flag of ["extractor.twitter.retweets=true", "extractor.twitter.replies=false", "-R", "--sleep"]) expect(argv).not.toContain(flag);
  });

  it.each([
    ["2025-02-28", "2025-03-01"],
    ["2024-12-31", "2025-01-01"],
  ])("includes the whole 'To' day %s by sending %s to --date-before", (dateTo, before) => {
    expect(valueAfter(firstArgv(makeSpec({ dateTo })), "--date-before")).toBe(before);
  });

  it("drops the cookies flag when the browser is none", () => {
    expect(firstArgv(makeSpec({ advanced: adv({ cookies: { browser: "none" } }) }))).not.toContain("--cookies-from-browser");
  });

  it("lets the spec cookies win over the settings cookies", () => {
    const spec = makeSpec({ advanced: adv({ cookies: { browser: "firefox", profile: "work" } }) });
    const argv = buildCommand(spec, { ...settings, cookies: { browser: "edge" } })[0]!.argv;
    expect(argv).toContain("firefox:work");
    expect(argv).not.toContain("edge");
  });

  it("emits a post-level abort cutoff for X when sincePostId is set", () => {
    const steps = buildCommand(
      makeSpec({ media: "all", advanced: adv({ sincePostId: "2120165612320411776", abortAfterSkipped: 20 }) }),
      settings,
    );
    expect(steps).toHaveLength(1);
    for (const { argv } of steps) {
      const pinnedAt = argv.indexOf("extractor.twitter.pinned=false");
      expect(pinnedAt).toBeGreaterThan(0);
      expect(argv[pinnedAt - 1]).toBe("-o");
      expect(argv.indexOf("--post-filter")).toBeGreaterThan(pinnedAt);
      expect(valueAfter(argv, "--post-filter")).toBe("int(retweet_id or tweet_id) > 2120165612320411776 or abort()");
      expect(argv).toContain("-T");
    }
    expect(formatCommand(steps[0]!.argv)).toContain(
      "  --post-filter 'int(retweet_id or tweet_id) > 2120165612320411776 or abort()' `",
    );
  });

  it.each([
    ["instagram", "berryooon", "4033139353696657192", "locals().get('pinned') or int(locals().get('post_id') or media_id) > 4033139353696657192 or abort()"],
    ["url", "https://fapello.com/takomayuyi/", "2466", "int(id) > 2466 or terminate()"],
    ["pixiv", "12345", "987654", "int(id) > 987654 or abort()"],
  ] as const)("emits the post-level cutoff of %s", (site, account, sincePostId, filter) => {
    const steps = buildCommand(makeSpec({ site, account, media: "all", advanced: adv({ sincePostId }) }), settings);
    for (const { argv } of steps) {
      expect(argv.indexOf("--post-filter")).toBeGreaterThan(0);
      expect(valueAfter(argv, "--post-filter")).toBe(filter);
      expect(argv.join(" ")).not.toContain("twitter.");
    }
  });
});

describe("buildCommand: other sites", () => {
  it("uses the pasted URL for site url and derives a folder from it", () => {
    const argv = firstArgv(makeSpec({ site: "url", account: "https://example.com/gallery/abc" }));
    expect(argv.at(-1)).toBe("https://example.com/gallery/abc");
    expect(directoryOf(argv)).toEqual(["example.com_abc", "Image"]);
    expect(argv).toContain(`${ROOT}/example.com_abc/archive.sqlite3`);
    expect(argv.join(" ")).not.toContain("twitter.");
  });

  it("uses the instagram profile URL", () => {
    expect(firstArgv(makeSpec({ site: "instagram", account: "someone" })).at(-1)).toBe("https://www.instagram.com/someone/");
  });

  it("does not send twitter-only options to other sites", () => {
    const spec = makeSpec({ site: "reddit", account: "someone", advanced: adv({ retweets: true, replies: true, imageSize: "large" }) });
    expect(firstArgv(spec).join(" ")).not.toContain("twitter.");
  });
});

describe("formatCommand", () => {
  it("prints one flag per line with backtick continuations", () => {
    expect(formatCommand(firstArgv(referenceSpec()))).toBe(
      [
        "gallery-dl `",
        "  -d D:/Photos/p/scrapper `",
        "  -o 'directory=[\"username\",\"Image\"]' `",
        "  -o extractor.twitter.videos=true `",
        "  --filter \"extension in ('jpg','jpeg','png','webp','gif')\" `",
        "  --download-archive D:/Photos/p/scrapper/username/archive.sqlite3 `",
        "  --no-colors `",
        "  --cookies-from-browser firefox `",
        '  "https://x.com/username/media"',
      ].join("\n"),
    );
  });

  it.each<[string, string[], string | undefined, string]>([
    ["keeps a switch off the next argument's line", ["--simulate", URL_X], undefined, `gallery-dl \`\n  --simulate \`\n  "${URL_X}"`],
    ["keeps a single token on one line", ["--version"], "C:\\tools\\gallery-dl.exe", "C:\\tools\\gallery-dl.exe `\n  --version"],
    ["doubles single quotes when double quotes would expand", ["--filter", "a'b$c"], "gallery-dl", "gallery-dl `\n  --filter 'a''b$c'"],
    ["quotes values with spaces only", ["-d", "D:/a b", "--range", "1-10"], undefined, "gallery-dl `\n  -d 'D:/a b' `\n  --range 1-10"],
    ["leaves flag-only lines alone", ["--no-skip", "--write-metadata"], undefined, "gallery-dl `\n  --no-skip `\n  --write-metadata"],
    ["returns just the exe for an empty argv", [], undefined, "gallery-dl"],
  ])("%s", (_name, argv, exe, text) => {
    expect(formatCommand(argv, exe).replaceAll("\r\n", "\n")).toBe(text);
  });
});

describe("parallel downloads", () => {
  const bluesky = (advanced: Partial<Advanced> = {}, overrides: Partial<JobSpec> = {}) =>
    makeSpec({ site: "bluesky", account: "name.bsky.social", media: "all", advanced: adv({ parallel: 4, ...advanced }), ...overrides });
  const partDir = (worker: number, folder = "name.bsky.social") => `downloader.part-directory="${ROOT}/${folder}/.gather-parts/w${worker}"`;

  it("gives each step one argv per worker, each with its slice and its own part folder", () => {
    const steps = buildCommand(bluesky(), settings);
    expect(steps.map((step) => step.workers?.length)).toEqual([4]);
    const [first, , , fourth] = steps[0]!.workers!;
    const base = steps[0]!.argv;
    expect(first).toEqual([...base.slice(0, -1), "--range", "1::4", "-o", partDir(1), base.at(-1)]);
    expect(fourth).toContain("4::4");
    expect(steps[0]!.workers![1]).toContain(partDir(2));
  });

  it("keeps the single-process argv unchanged", () => {
    const single = buildCommand(bluesky({ parallel: undefined }), settings);
    expect(buildCommand(bluesky(), settings).map((step) => step.argv)).toEqual(single.map((step) => step.argv));
    expect(single[0]!.workers).toBeUndefined();
  });

  it("slices only the newest files when a limit is set", () => {
    const [step] = buildCommand(bluesky({ range: 100, parallel: 3 }), settings);
    expect(step!.argv).toContain("1-100");
    expect(step!.workers!.map((argv) => valueAfter(argv, "--range"))).toEqual(["1:101:3", "2:101:3", "3:101:3"]);
    for (const argv of step!.workers!) expect(argv.filter((token) => token === "--range")).toHaveLength(1);
  });

  it("runs up to 128 processes, and no more than there are files to take", () => {
    expect(workerCount(bluesky({ parallel: 128 }))).toBe(128);
    expect(workerCount(bluesky({ parallel: 500 }))).toBe(128);
    expect(workerCount(bluesky({ parallel: 128, range: 10 }))).toBe(10);
    expect(buildCommand(bluesky({ parallel: 4, range: 1 }), settings)[0]!.workers).toBeUndefined();
  });

  it("refuses sites that limit requests and layouts that create folders mid-run", () => {
    expect(parallelBlock({ site: "x", account: "username", layout: { kind: "byType" } })).toMatch(/limits requests/);
    expect(parallelBlock({ site: "bluesky", account: "name.bsky.social", layout: { kind: "byTypeYear" } })).toBe(
      "Parallel downloads aren't available for this account's folders.",
    );
    for (const url of ["https://example.com/gallery", "https://bsky.app/profile/name"]) {
      expect(parallelBlock({ site: "url", account: url, layout: { kind: "flat" } }), url).toBeNull();
    }
    expect(workerCount(makeSpec({ advanced: adv({ parallel: 4 }) }))).toBe(1);
    expect(workerCount(bluesky({}, { layout: { kind: "byMonth" } }))).toBe(1);
    expect(buildCommand(bluesky({}, { layout: { kind: "byMonth" } }), settings)[0]!.workers).toBeUndefined();
  });

  it("keeps the rate limit of a named site pasted as another URL", () => {
    for (const url of [URL_X, "https://www.instagram.com/username/", "https://old.reddit.com/user/username"]) {
      expect(parallelBlock({ site: "url", account: url, layout: { kind: "flat" } }), url).toMatch(/limits requests/);
    }
    expect(workerCount(makeSpec({ site: "url", account: URL_X, layout: { kind: "flat" }, advanced: adv({ parallel: 4 }) }))).toBe(1);
  });

  it("slices any first-last range and refuses one it cannot split", () => {
    const argv = (range: string) => ["--range", range, "--filter", "True", "https://example.com/a"];
    const sliceOf = (range: string, index: number) => valueAfter(workerArgv(argv(range), index, 2, `${ROOT}/a/.gather-parts/w${index}`), "--range");
    expect([sliceOf("5-20", 1), sliceOf("5-20", 2)]).toEqual(["5:21:2", "6:21:2"]);
    expect(sliceOf("3-", 2)).toBe("4::2");
    expect(() => sliceOf("1:10", 1)).toThrow(/cannot split/);
  });

  it("adds a pass-everything filter to a step without one", () => {
    const argv = workerArgv(["-d", ROOT, "https://example.com/a"], 2, 2, `${ROOT}/a/.gather-parts/w2`);
    expect(argv).toEqual(["-d", ROOT, "--filter", "True", "--range", "2::2", "-o", partDir(2, "a"), "https://example.com/a"]);
  });

  it("names the folder to create before the workers start", () => {
    expect(stepTargetDirs(bluesky(), settings, "videos")).toEqual([`${ROOT}/name.bsky.social/Video`]);
    expect(stepTargetDirs(bluesky(), settings, "all")).toEqual([`${ROOT}/name.bsky.social/Image`, `${ROOT}/name.bsky.social/Video`]);
    expect(stepTargetDirs(bluesky({}, { layout: { kind: "flat" } }), settings, "all")).toEqual([`${ROOT}/name.bsky.social`]);
  });
});

describe("probeArgv", () => {
  it("asks for one item, from the page a run downloads", () => {
    expect(probeArgv(makeSpec({ media: "all" }), settings).at(-1)).toBe(URL_X);
    expect(probeArgv(makeSpec(), settings).slice(0, 3)).toEqual(["-j", "--range", "1"]);
  });
});

import { identityStep } from "./account-id";
import { describe } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { isoDay, jobSpec } from "@grabberx/shared/testing/arbitraries";
import { browsedStep, buildCommand, checkSteps, formatCommand, isTikTokStep, pageStep, parallelBlock, probeArgv, stepTargetDirs, tiktokStep, withoutHold, workerArgv, workerCount } from "./command";
import { phoneSteps } from "./phone-downloads";
import { folderNameFor, siteDef } from "./sites";
import { DEFAULT_ADVANCED } from "./spec";
import { contentOf, isStory, storiesOf, takesPosts, withContent } from "./stories";
import type { JobSpec } from "./spec";
import { archiveEntrySite } from "./site-split";
import { archiveTipFromEntries, cutoffOf, cutoffSiteOf } from "./twitter-id";

const SETTINGS = { mediaRoot: "D:\\Media Files", cookies: { browser: "firefox" as const } };
const after = (argv: string[], flag: string) => argv[argv.indexOf(flag) + 1];
const count = (argv: string[], flag: string) => argv.filter((arg) => arg === flag).length;

const postsOnly = (spec: JobSpec) => withContent(spec, ["posts"]);
const postSteps = (spec: JobSpec) => buildCommand(spec, SETTINGS).filter(({ label }) => !isStory(label));

/** What PowerShell hands the program for a line of `formatCommand`: its quoting rules, without variables. */
function powershell(command: string): string[] {
  const words: string[] = [];
  let word: string | null = null;
  let quote = "";
  const single = "'‘’‚‛";
  const double = "\"“”„";
  for (let at = 0; at < command.length; at++) {
    const char = command[at]!;
    if (quote) {
      const closes = quote === "'" ? single.includes(char) : double.includes(char);
      if (!closes) {
        if (quote === "\"" && (char === "$" || char === "`")) throw new Error("PowerShell would expand this");
        word += char;
      } else if ((quote === "'" ? single : double).includes(command[at + 1] || "\n")) word += command[++at]!;
      else quote = "";
    } else if (char === "`" && command[at + 1] === "\n") at++;
    else if (/\s/.test(char)) {
      if (word !== null) words.push(word);
      word = null;
    } else if (single.includes(char) || double.includes(char)) {
      quote = single.includes(char) ? "'" : "\"";
      word ??= "";
    } else word = (word ?? "") + char;
  }
  return word === null ? words : [...words, word];
}

describe("the command a download runs", () => {
  holds("it starts in the media folder, ends with the address, and keeps one record per account", [jobSpec], (spec) => {
    const folder = folderNameFor(spec);
    return buildCommand(spec, SETTINGS).every(({ label, argv }) =>
      argv[0] === "-d" && argv[1] === "D:\\Media Files" &&
      argv.at(-1) === (isStory(label) ? siteDef(spec.site).storyUrlFor!(label, spec.account) : siteDef(spec.site).urlFor(spec.account)) &&
      count(argv, "--download-archive") === 1 && after(argv, "--download-archive") === `D:\\Media Files/${folder}/archive.sqlite3` &&
      count(argv, "--filter") === 1 && count(argv, "--post-filter") <= 1 && count(argv, "--range") <= 1);
  }, { runs: 300 });

  holds("photos come before videos, each asked for once", [jobSpec], (spec) => {
    const labels = postSteps(spec).map(({ label }) => label).join();
    return !takesPosts(spec) ? labels === "" : spec.media === "all" ? labels === "all" || labels === "images,videos" : labels === spec.media;
  });

  holds("photos and videos walk the profile once, unless a limit would then count both together", [jobSpec], (spec) => {
    const { range, abortAfterSkipped } = spec.advanced;
    const stopsAtPost = cutoffSiteOf(spec) !== null && cutoffOf(spec) !== undefined;
    const one = spec.media === "all" && range === undefined && (abortAfterSkipped === undefined || stopsAtPost);
    return (buildCommand(postsOnly(spec), SETTINGS)[0]!.label === "all") === one;
  }, { runs: 300 });

  holds("every option of X has the prefix without which gallery-dl drops it", [jobSpec], (spec) =>
    buildCommand(spec, SETTINGS).every(({ argv }) => argv.every((arg, at) => argv[at - 1] !== "-o" || !arg.startsWith("twitter."))) &&
    (spec.site !== "x" || buildCommand(spec, SETTINGS).every(({ argv }) => argv.includes("extractor.twitter.videos=true"))));

  holds("the last day asked for is part of the download", [jobSpec, isoDay], (spec, dateTo) => {
    const [step] = buildCommand({ ...postsOnly(spec), dateFrom: undefined, dateTo }, SETTINGS);
    return Date.parse(after(step!.argv, "--date-before")!) - Date.parse(dateTo) === 86_400_000;
  });

  holds("a drive or the root keeps its slash", [jobSpec, fc.constantFrom("D:\\", "D:", "/", "D:/")], (spec, mediaRoot) =>
    /^([A-Z]:)?\/$/.test(buildCommand(spec, { ...SETTINGS, mediaRoot })[0]!.argv[1]!) && !after(buildCommand(spec, { ...SETTINGS, mediaRoot })[0]!.argv, "--download-archive")!.includes("//"));

  holds("the text shown reads back in PowerShell as the very same arguments", [jobSpec, fc.string({ unit: fc.constantFrom(..."ab '\"$`“”„‘’‚‛{}[]()%&|;,\\/?=".split("")), minLength: 1, maxLength: 20 })], (spec, odd) => {
    const argv = [...buildCommand(spec, SETTINGS)[0]!.argv.slice(0, -1), "-o", `x=${odd}`, `https://a.example/${odd.replace(/\s/g, "")}`];
    return JSON.stringify(powershell(formatCommand(argv))) === JSON.stringify(["gallery-dl", ...argv]);
  }, { runs: 500 });
});

describe("stories beside the posts", () => {
  holds("posts are downloaded exactly as they would be without the stories", [jobSpec.filter(takesPosts)], (spec) =>
    JSON.stringify(postSteps(spec)) === JSON.stringify(buildCommand(postsOnly(spec), SETTINGS)));

  holds("stories come first, since they go away, and highlights last", [jobSpec], (spec) => {
    const order = buildCommand(spec, SETTINGS).map(({ label }) => (isStory(label) ? label : "posts")).filter((label, at, all) => label !== all[at - 1]);
    return order.join() === contentOf(spec).join();
  });

  holds("nothing stops the listing of stories early, and they go to a folder of their own in any layout", [jobSpec], (spec) =>
    buildCommand(spec, SETTINGS).filter(({ label }) => isStory(label)).every(({ argv }) =>
      !argv.includes("--post-filter") && !argv.includes("-T") && !argv.includes("-P") && after(argv, "-o") === `directory=["${folderNameFor(spec)}","Stories"]`));

  holds("a day is asked of each story, never of the whole listing", [jobSpec.filter((spec) => storiesOf(spec).length > 0)], (spec) => {
    const dated: JobSpec = { ...spec, dateFrom: "2026-02-03", dateTo: "2026-02-28" };
    return buildCommand(dated, SETTINGS).filter(({ label }) => isStory(label)).every(({ argv }) =>
      !argv.includes("--date-after") && !argv.includes("--date-before") &&
      argv[argv.indexOf("--filter") + 1]!.endsWith(" and date >= datetime(2026, 2, 3) and date < datetime(2026, 3, 1)"));
  });

  holds("a story in the archive names its site, and is never taken for the account's newest post", [fc.constantFrom("instagram" as const, "tiktok" as const), fc.stringMatching(/^[1-9]\d{18}$/)], (site, id) => {
    const spec: JobSpec = { site, account: "name", content: ["stories"], media: "all", layout: { kind: "byType" }, simulate: false, advanced: DEFAULT_ADVANCED };
    const prefix = buildCommand(spec, SETTINGS)[0]!.argv.find((arg) => arg.includes("archive-prefix="))!.split("=")[1]!;
    const [post, story] = ["", prefix.slice(site.length)].map((mark) => `${site}${mark}${id}${site === "tiktok" ? "_0_" : ""}`) as [string, string];
    return archiveEntrySite(story) === site && archiveTipFromEntries([story]) === undefined && archiveTipFromEntries([post]) !== undefined;
  });

  holds("a site without them never gets a step for them", [jobSpec], (spec) => storiesOf(spec).every((kind) => siteDef(spec.site).stories.includes(kind)));
});

describe("several downloads at once", () => {
  holds("the workers share the files out: none is missed, none is taken twice", [fc.integer({ min: 2, max: 128 }), fc.option(fc.integer({ min: 1, max: 600 }), { nil: undefined }), fc.integer({ min: 1, max: 9 })], (workers, last, first) => {
    const range = last === undefined ? [] : ["--range", `${first}-${first + last - 1}`];
    const total = first - 1 + (last ?? 400);
    const taken: number[] = [];
    for (let worker = 1; worker <= workers; worker++) {
      const argv = workerArgv(["--filter", "True", ...range, "url"], worker, workers, "parts");
      const [start, stop, step] = after(argv, "--range")!.split(":") as [string, string, string];
      for (let file = Number(start); file < (stop ? Number(stop) : total + 1); file += Number(step)) taken.push(file);
    }
    const from = last === undefined ? 1 : first;
    return taken.sort((a, b) => a - b).join() === Array.from({ length: total - from + 1 }, (_, at) => from + at).join();
  });

  holds("TikTok's posts are shared out by grabberX's own reader, one share each, and the newest few are left to one process", [jobSpec.filter(({ site, postId }) => site === "tiktok" && postId === undefined)], (spec) =>
    buildCommand(spec, SETTINGS).filter(({ label }) => !isStory(label)).every((step) => {
      const read = tiktokStep(step, spec, "ex");
      const { range, sincePostId, abortAfterSkipped } = spec.advanced;
      const all = [read.argv, ...(read.workers ?? [])];
      const shares = (read.workers ?? []).map((argv) => argv.find((arg) => arg.startsWith("extractor.tiktok.gx-share="))?.split("=")[1]);
      return isTikTokStep(step) &&
        all.every((argv) => argv[1] === "ex" && argv.at(-1) === `tt:${step.argv.at(-1)}` && after(argv, "--filter") === after(step.argv, "--filter") &&
          argv.includes(`extractor.tiktok.gx-since=${sincePostId}`) === (sincePostId !== undefined) &&
          // Nothing ends the list early but the point nothing is missing under, and nothing older is tried where only some is wanted.
          argv.includes("-T") === (sincePostId === undefined && abortAfterSkipped !== undefined) &&
          argv.includes("extractor.tiktok.gx-again=false") === (range !== undefined || Boolean(spec.dateFrom || spec.dateTo) || spec.simulate) &&
          argv.find((arg) => arg.startsWith("extractor.tiktok.gx-takes="))?.split("=")[1] === (step.label === "all" ? undefined : step.label) &&
          argv.includes("extractor.tiktok.gx-notes=false") === spec.simulate) &&
        read.argv.includes("--range") === (range !== undefined) &&
        shares.join() === (range === undefined ? (step.workers ?? []).map((_, at) => `${at}/${step.workers!.length}`).join() : "") &&
        (read.workers ?? []).every((argv) => !argv.includes("--range"));
    }), { runs: 300 });

  holds("only where the site and the folders allow it, and never more than were asked for or than there are files", [jobSpec], (spec) => {
    const workers = workerCount(spec);
    const { parallel = 1, range = Infinity } = spec.advanced;
    const steps = buildCommand(spec, SETTINGS);
    return (
      workers >= 1 && workers <= Math.min(Math.max(1, parallel), range) &&
      (workers === 1 || (parallelBlock(spec) === null && (spec.layout.kind === "byType" || spec.layout.kind === "flat"))) &&
      steps.every((step) => (step.workers?.length ?? 1) === (isStory(step.label) ? 1 : workers)) &&
      new Set(steps.find(({ label }) => !isStory(label))?.workers?.map((argv) => argv.find((arg) => arg.startsWith("downloader.part-directory")))).size === (workers === 1 || !takesPosts(spec) ? 0 : workers)
    );
  }, { runs: 300 });

  holds("a site that limits requests is never walked by two, also when its page is pasted", [jobSpec.filter(({ site }) => ["x", "instagram", "pixiv", "reddit"].includes(site))], (spec) => {
    const parallel = { ...spec.advanced, parallel: 8 };
    const pasted: JobSpec = { ...spec, site: "url", account: siteDef(spec.site).urlFor(spec.account), advanced: parallel };
    return workerCount({ ...spec, advanced: parallel }) === 1 && workerCount(pasted) === 1;
  });

  holds("a range it cannot split is refused, not dropped", [fc.constantFrom("1,2", "1-5,8", "::2", "a")], (range) => {
    try {
      workerArgv(["--range", range, "url"], 1, 2, "parts");
      return false;
    } catch {
      return true;
    }
  });

  holds("the folders a step makes first are the ones its files go to", [jobSpec.filter(({ layout }) => layout.kind === "byType" || layout.kind === "flat")], (spec) =>
    buildCommand(spec, SETTINGS).every(({ label, argv }) => {
      const directory = after(argv, "-o")!;
      return stepTargetDirs(spec, SETTINGS, label).every((dir) => dir.startsWith("D:\\Media Files/") && directory.includes(dir.split("/").slice(1).map((part) => `"${part}"`).join(",")));
    }));
});

describe("the other forms of the same command", () => {
  holds("a check downloads nothing and writes only to its copy of the archive", [jobSpec], (spec) =>
    checkSteps(spec, SETTINGS, "copy.sqlite3").every(({ argv, workers }) =>
      argv.includes("--no-download") && !argv.includes("--simulate") && !argv.includes("--no-skip") && workers === undefined &&
      after(argv, "--download-archive") === "copy.sqlite3" && !argv.join(" ").includes("archive.sqlite3")));

  holds("a phone gives files the same names and folders as the PC, but keeps its record in its own storage", [jobSpec], (spec) => {
    const dirs = { root: "/media", archives: "/data/archives", parts: "/data/parts" };
    const own = phoneSteps(spec, dirs);
    const pc = buildCommand({ ...spec, advanced: { ...spec.advanced, parallel: undefined } }, SETTINGS).map((step) => identityStep(isTikTokStep(step) ? tiktokStep(step, spec) : step, spec));
    return own.length === pc.length && own.every((argv, at) =>
      after(argv, "-o") === after(pc[at]!.argv, "-o") && after(argv, "--filter") === after(pc[at]!.argv, "--filter") &&
      after(argv, "--post-filter") === after(pc[at]!.argv, "--post-filter") && argv.at(-1) === pc[at]!.argv.at(-1) &&
      after(argv, "--download-archive") === `/data/archives/${folderNameFor(spec)}.sqlite3` &&
      argv.includes("path-restrict=windows") && !argv.includes("--cookies-from-browser") && !argv.includes("--write-metadata"));
  });

  holds("a page that is read keeps the filter, folders and archive, and letting go of the player changes nothing else", [jobSpec, fc.boolean()], (spec, ffmpeg) => {
    const reader = { extractors: "ex", ...(ffmpeg ? { ffmpeg: "ff.exe" } : {}), firefox: { name: "UA", profile: "P" } };
    return buildCommand(spec, SETTINGS).every((step) => {
      const read = pageStep(step, spec, reader);
      const held = pageStep(step, spec, { ...reader, browser: true });
      const saved = browsedStep(read, "page.json");
      return (
        read.argv.slice(2, step.argv.length + 1).join("\0") === step.argv.slice(0, -1).join("\0") && read.argv.at(-1) === `page:${step.argv.at(-1)}` &&
        held.argv.length === read.argv.length + 2 && withoutHold(held).argv.join("\0") === read.argv.join("\0") &&
        saved.argv.at(-1) === read.argv.at(-1) && saved.argv.includes("extractor.page.saved=page.json") &&
        read.argv.some((arg) => arg.startsWith("extractor.page.firefox=")) === (spec.advanced.cookies.browser === "firefox")
      );
    });
  });

  holds("the count of an account's posts is asked for without touching its record", [jobSpec], (spec) => {
    const argv = probeArgv(spec, SETTINGS);
    return argv[0] === "-j" && after(argv, "--range") === "1" && !argv.includes("--download-archive") && argv.at(-1)!.startsWith(siteDef(spec.site).urlFor(spec.account));
  });

  holds("one post of X is asked for by itself, with nothing that stops early", [fc.stringMatching(/^[1-9]\d{17}$/)], (postId) => {
    const spec: JobSpec = { site: "x", account: "name", postId, media: "all", layout: { kind: "byType" }, simulate: false, advanced: { ...DEFAULT_ADVANCED, sincePostId: "5", abortAfterSkipped: 3 } };
    const { argv } = buildCommand(spec, SETTINGS)[0]!;
    return argv.at(-1) === `https://x.com/name/status/${postId}` && !argv.includes("--post-filter") && !argv.includes("-T");
  }, { runs: 20 });
});

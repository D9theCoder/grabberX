import { AT_ONCE_MAX } from "./at-once";
import type { Advanced, JobSpec, Layout, Settings, Step, StoryKind } from "./spec";
import { folderNameFor, siteDef, siteForUrl, VIDEO_EXTENSIONS } from "./sites";
import { storyOfLink } from "./shared-link";
import { contentOf, isStory, STORIES_FOLDER, storyArchivePrefix } from "./stories";
import { cutoffOf, cutoffSiteOf, postFilterFlagsFor } from "./twitter-id";

type CommandSettings = Pick<Settings, "mediaRoot" | "cookies"> & {
  /** gallery-dl lists an X account's photos and videos one after the other (`listsPhotosFirst`), so each kind is a step. */
  photosFirst?: boolean;
};
type StepMedia = Exclude<Step["label"], StoryKind>;

/** gallery-dl 1.32.19 twitter defaults: retweets off, replies on. */
const TWITTER_DEFAULTS = { retweets: false, replies: true };
const RETRIES_DEFAULT = 4;
/** Each worker's unfinished files go here, inside the account folder (same drive, so the final move is a rename). */
export const WORKER_PARTS_DIR = ".gather-parts";

/**
 * Why this run can't use parallel downloads, or null. Every worker lists the whole profile, so the site mustn't
 * rate-limit that; and gallery-dl fails when two workers create the same year or month folder.
 */
export function parallelBlock(spec: Pick<JobSpec, "site" | "layout" | "account">): string | null {
  const site = (spec.site === "url" ? siteForUrl(spec.account) : null) ?? siteDef(spec.site);
  if (!site.parallel) return `${site.label} limits requests, so it downloads one file at a time.`;
  const fixed = spec.layout.kind === "byType" || spec.layout.kind === "flat";
  return fixed ? null : "Parallel downloads aren't available for this account's folders.";
}

export function workerCount(spec: JobSpec): number {
  const asked = spec.advanced.parallel ?? 1;
  if (asked < 2 || parallelBlock(spec) !== null) return 1;
  // One more than there are files to take would only list the profile and find nothing for itself.
  return Math.max(1, Math.min(AT_ONCE_MAX, Math.floor(asked), spec.advanced.range ?? AT_ONCE_MAX));
}

/**
 * Whether photos and videos can come from one walk of the profile, which costs half the requests of two. Not when a
 * setting counts files of one kind: "newest N" is N of each, and "stop after N skipped" without an update cutoff could
 * stop at N held photos before it reached the videos of an account that only ever saved photos.
 */
function inOnePass(spec: JobSpec, { photosFirst }: CommandSettings): boolean {
  const { range, abortAfterSkipped } = spec.advanced;
  if (photosFirst && isXMedia(targetUrl(spec))) return false;
  if (spec.media !== "all" || range !== undefined) return false;
  return abortAfterSkipped === undefined || spec.postId !== undefined || (cutoffSiteOf(spec) !== null && cutoffOf(spec) !== undefined);
}

export function buildCommand(spec: JobSpec, settings: CommandSettings): Step[] {
  const one = storyOfLink(spec);
  if (one) return [{ label: one, argv: storyArgv(spec, settings, one) }];
  const labels: StepMedia[] = spec.media !== "all" ? [spec.media] : inOnePass(spec, settings) ? ["all"] : ["images", "videos"];
  return contentOf(spec).flatMap((kind): Step[] =>
    kind === "posts"
      ? labels.map((label) => withWorkers(spec, settings, { label, argv: argvFor(spec, settings, label) }))
      // A handful of files at most, so one process.
      : [{ label: kind, argv: storyArgv(spec, settings, kind) }],
  );
}

/**
 * An update's commands with `--no-download`, which still records every new file in the archive. `archiveCopy`
 * must therefore be a throwaway: on the real archive the next update would skip all of them.
 */
export function checkSteps(spec: JobSpec, settings: CommandSettings, archiveCopy: string): Step[] {
  const advanced: Advanced = { ...spec.advanced, writeMetadata: false, noSkip: false };
  delete advanced.parallel;
  return buildCommand({ ...spec, simulate: false, advanced }, settings).map(({ label, argv }) => {
    const archive = argv.indexOf("--download-archive");
    if (archive === -1) throw new Error("A check needs its own copy of the archive.");
    const own = [...argv];
    own[archive + 1] = archiveCopy;
    own.splice(own.length - 1, 0, "--no-download");
    return { label, argv: own };
  });
}

/** What reads a page: the folder with grabberX's own extractor, and ffmpeg, which joins a video with its sound. */
export interface PageReader {
  extractors: string;
  ffmpeg?: string;
  /** The user's own Firefox: what it calls itself, and the folder of the profile used last. */
  firefox?: { name: string; profile: string };
  /** A browser window can start a page's player, so a page that has one gives nothing before that. */
  browser?: boolean;
}

const HOLD = "extractor.page.hold=always";

/**
 * The same step for a site gallery-dl doesn't know: its page is read instead (ADR-42). The filter, folders and archive
 * stay as they are. One process, since every worker would load the page and ask yt-dlp again.
 */
export function pageStep({ label, argv }: Step, spec: Pick<JobSpec, "media" | "advanced">, reader: PageReader): Step {
  return {
    label,
    argv: [
      "-X",
      reader.extractors,
      ...argv.slice(0, -1),
      ...flag("-o", spec.media === "images" ? "extractor.page.videos=false" : ""),
      ...flag("-o", reader.browser ? HOLD : ""),
      ...flag("-o", reader.ffmpeg && `extractor.page.ffmpeg=${reader.ffmpeg}`),
      // A check the user passed in Firefox counts for that browser only, and the cookies used here are Firefox's.
      ...(spec.advanced.cookies.browser === "firefox" && !spec.advanced.cookies.profile?.trim() && reader.firefox
        ? ["-o", `extractor.page.user-agent=${reader.firefox.name}`, "-o", `extractor.page.firefox=${reader.firefox.profile}`]
        : []),
      `page:${argv.at(-1)}`,
    ],
  };
}

const TIKTOK_POST = /^https:\/\/www\.tiktok\.com\/@[^/]*\/(?:video|photo)\/\d+/;
const TIKTOK_STORIES = /^https:\/\/www\.tiktok\.com\/@[^/]+\/stories$/;
const TIKTOK_PROFILE = /^https:\/\/www\.tiktok\.com\/@[^/?#]+$/;

/**
 * Whether grabberX's own reader does a step better than gallery-dl: an account's posts, which gallery-dl lists to the end
 * before it takes the first, TikTok's stories, and one TikTok post, which can be a story.
 */
export const isTikTokStep = ({ argv, workers }: Step): boolean =>
  TIKTOK_PROFILE.test(argv.at(-1)!) || (!workers && (TIKTOK_STORIES.test(argv.at(-1)!) || TIKTOK_POST.test(argv.at(-1)!)));

/** The arguments without a flag and its value. */
function without(argv: string[], flag: string): string[] {
  const at = argv.indexOf(flag);
  return at < 0 ? argv : [...argv.slice(0, at), ...argv.slice(at + 2)];
}

/**
 * The step for an account's posts (ADR-51). The reader is told where an update may stop, so "-T", which could end it at a
 * photo post that is half here, has nothing left to do. Posts it couldn't get before are tried again, but not where the
 * user asked for some of the account only.
 */
function tiktokListing(step: Step, spec: JobSpec, reader: string[]): Step {
  const { range, sincePostId } = spec.advanced;
  const some = range !== undefined || spec.dateFrom !== undefined || spec.dateTo !== undefined;
  const options = [
    ...flag("-o", sincePostId && `extractor.tiktok.gx-since=${sincePostId}`),
    ...flag("-o", step.label === "all" ? "" : `extractor.tiktok.gx-takes=${step.label}`),
    ...flag("-o", some || spec.simulate ? "extractor.tiktok.gx-again=false" : ""),
    ...flag("-o", spec.simulate ? "extractor.tiktok.gx-notes=false" : ""),
  ];
  const read = (argv: string[], own: string[] = []) => [
    ...reader, ...(sincePostId ? without(argv, "-T") : argv).slice(0, -1), ...options, ...own, `tt:${argv.at(-1)}`,
  ];
  const { workers, ...one } = step;
  const alone = { ...one, argv: read(step.argv) };
  // The newest files are counted, which one process does without listing the rest.
  if (!workers || range !== undefined) return alone;
  // Each worker opens its own posts only, and none is left out when their lists differ, as one post by its place would be.
  return { ...alone, workers: workers.map((argv, index) => read(without(argv, "--range"), ["-o", `extractor.tiktok.gx-share=${index}/${workers.length}`])) };
}

/**
 * A step `isTikTokStep` knows, for `grabberx_tiktok.py` (ADR-47, ADR-51). Only the site can say whether one link is a story,
 * so that reader marks it, and the folder and the archive go by the mark. `extractors` is left out on the phone, which has
 * the reader built in.
 */
export function tiktokStep(step: Step, spec: JobSpec, extractors?: string): Step {
  const url = step.argv.at(-1)!;
  if (TIKTOK_PROFILE.test(url)) return tiktokListing(step, spec, extractors ? ["-X", extractors] : []);
  const folder = folderNameFor(spec);
  const own = step.argv.slice(0, -1);
  if (TIKTOK_POST.test(url)) {
    const at = own.findIndex((arg) => arg.startsWith("directory="));
    const before = JSON.parse(own[at]!.slice("directory=".length)) as string[] | Record<string, string[]>;
    own[at] = `directory=${JSON.stringify({ "locals().get('gx_story')": [folder, STORIES_FOLDER], ...(Array.isArray(before) ? { "": before } : before) })}`;
    own.push("-o", `extractor.tiktok.archive-prefix=${storyArchivePrefix("tiktok").replace("story_", "{gx_story:?//}")}`);
  }
  return { ...step, argv: [...(extractors ? ["-X", extractors] : []), ...own, `tt:${url}`] };
}

/** A page step that takes the pictures of a page whose player no browser could start. */
export function withoutHold({ label, argv }: Step): Step {
  return { label, argv: argv.filter((arg, at) => arg !== HOLD && argv[at + 1] !== HOLD) };
}

/** A page step that takes what the browser window read (`file`) instead of asking the site for the page (ADR-43). */
export function browsedStep({ label, argv }: Step, file: string): Step {
  return { label, argv: [...argv.slice(0, -1), "-o", `extractor.page.saved=${file}`, argv.at(-1)!] };
}

function withWorkers(spec: JobSpec, settings: CommandSettings, step: Step): Step {
  const count = workerCount(spec);
  if (count < 2) return step;
  const partsRoot = `${rootPrefixOf(settings.mediaRoot)}${folderNameFor(spec)}/${WORKER_PARTS_DIR}`;
  const workers = Array.from({ length: count }, (_, index) =>
    workerArgv(step.argv, index + 1, count, `${partsRoot}/w${index + 1}`),
  );
  return { ...step, workers };
}

/** The folders a step writes to, made before the workers start: gallery-dl fails if two create one at once. */
export function stepTargetDirs(spec: JobSpec, settings: Pick<Settings, "mediaRoot">, label: Step["label"]): string[] {
  if (isStory(label)) return [`${rootPrefixOf(settings.mediaRoot)}${folderNameFor(spec)}/${STORIES_FOLDER}`];
  const kinds = label === "all" ? (["images", "videos"] as const) : [label];
  const dirs = kinds.map((kind) => `${rootPrefixOf(settings.mediaRoot)}${directoryFor(spec.layout, folderNameFor(spec), kind).join("/")}`);
  return [...new Set(dirs)];
}

/** The step's argv with one worker's file slice (`--range i::N`) and its own folder for `.part` files. */
export function workerArgv(argv: string[], index: number, count: number, partDir: string): string[] {
  const out: string[] = [];
  let first = 1;
  let last: number | undefined;
  for (let at = 0; at < argv.length; at++) {
    if (argv[at] !== "--range") {
      out.push(argv[at]!);
      continue;
    }
    const value = argv[++at] ?? "";
    const match = /^(\d*)-(\d*)$/.exec(value);
    // Dropping a range this cannot split would silently download the whole profile.
    if (!match) throw new Error(`Parallel downloads cannot split --range ${value}.`);
    first = Number(match[1]) || 1;
    last = match[2] ? Number(match[2]) : undefined;
  }
  // Without a filter gallery-dl skips with the extractor's shortcut and the workers' slices no longer line up.
  if (!out.includes("--filter")) out.splice(out.length - 1, 0, "--filter", "True");
  const slice = `${first + index - 1}:${last === undefined ? "" : last + 1}:${count}`;
  out.splice(out.length - 1, 0, "--range", slice, "-o", `downloader.part-directory=${JSON.stringify(partDir)}`);
  return out;
}

/** The media root for `-d`. A drive root ("D:\") or "/" keeps a slash: "D:" alone is the current folder on D. */
function rootOf(mediaRoot: string): string {
  const trimmed = mediaRoot.replace(/[\\/]+$/, "");
  return trimmed === "" || /^[A-Za-z]:$/.test(trimmed) ? `${trimmed}/` : trimmed;
}

const rootPrefixOf = (mediaRoot: string) => rootOf(mediaRoot).replace(/\/?$/, "/");

function targetUrl(spec: Pick<JobSpec, "site" | "account" | "postId">): string {
  if (spec.site === "x" && spec.postId) return `https://x.com/${spec.account}/status/${spec.postId}`;
  return siteDef(spec.site).urlFor(spec.account);
}

const isXMedia = (url: string) => /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/[^/?#]+\/media\/?$/i.test(url);

/** The one list of an account's media that holds these files, for a gallery-dl that would list the other before it. */
const listUrl = (url: string, media: StepMedia) => (isXMedia(url) && media !== "all" ? `${url}?filter=${media === "images" ? "photo" : "video"}` : url);

const flag = (name: string, value: string | number | undefined) => (value ? [name, String(value)] : []);

function argvFor(spec: JobSpec, settings: CommandSettings, media: StepMedia): string[] {
  const site = siteDef(spec.site);
  const { advanced, postId } = spec;
  const cutoffSite = postId ? null : cutoffSiteOf(spec);
  const cutoff = cutoffOf(spec);
  const onX = site.id === "x";
  return argvOf(spec, settings, settings.photosFirst ? listUrl(targetUrl(spec), media) : targetUrl(spec), [
    ...directoryFlags(spec.layout, folderNameFor(spec), media),
    ...site.mediaOptions(media),
  ], [
    // gallery-dl reads a site's options only under "extractor.": without it they are accepted and do nothing.
    ...flag("-o", site.supportsSize && advanced.imageSize !== "orig" ? `extractor.twitter.size=["${advanced.imageSize}"]` : ""),
    ...flag("-o", onX && advanced.retweets !== TWITTER_DEFAULTS.retweets ? `extractor.twitter.retweets=${advanced.retweets}` : ""),
    ...flag("-o", onX && advanced.replies !== TWITTER_DEFAULTS.replies ? `extractor.twitter.replies=${advanced.replies}` : ""),
  ], [
    // Stop at the newest stored post before --filter drops other extensions, which would never count as skips.
    ...(cutoffSite && cutoff ? postFilterFlagsFor(cutoffSite, cutoff) : []),
    // -T stops child and parent extractors (Fapello, Pixiv, Reddit, ...); -A would only stop the child.
    ...flag("-T", postId ? undefined : advanced.abortAfterSkipped?.toString()),
  ]);
}

/**
 * Stories or highlights. They have no end to look for, so nothing stops the listing early: a story that is here already
 * says nothing about the next one. In the archive they are marked as stories, since the newest of them is newer than the
 * account's newest post, and an update would otherwise skip the posts between the two. Dates are asked of each story:
 * --date-after goes by a whole highlight's date, and ends the run at the first one that is older.
 */
function storyArgv(spec: JobSpec, settings: CommandSettings, kind: StoryKind): string[] {
  const site = spec.site === "url" ? siteForUrl(spec.account)! : siteDef(spec.site);
  const url = spec.site === "url" ? spec.account : site.storyUrlFor!(kind, spec.account);
  const { dateFrom, dateTo, ...undated } = spec;
  const [option, only] = site.mediaOptions(spec.media);
  const files = [
    only,
    ...(dateFrom ? [`date >= ${pythonDate(dateFrom)}`] : []),
    ...(dateTo ? [`date < ${pythonDate(nextDay(dateTo))}`] : []),
  ].join(" and ");
  return argvOf(undated, settings, url, [
    "-o",
    `directory=${JSON.stringify([folderNameFor(spec), STORIES_FOLDER])}`,
    option!,
    files,
  ], [
    "-o",
    `extractor.${site.id}.archive-prefix=${storyArchivePrefix(site.id)}`,
    // Newest first, so "only the newest files" are those.
    ...(site.id === "instagram" ? ["-o", "extractor.instagram.order-files=desc"] : []),
  ], []);
}

/** What every step has, around what is its own: where files go and which kinds, the site's options, and where it stops. */
function argvOf(spec: JobSpec, settings: CommandSettings, url: string, files: string[], options: string[], stops: string[]): string[] {
  const { advanced, dateFrom, dateTo } = spec;
  return [
    "-d",
    rootOf(settings.mediaRoot),
    ...files,
    "--download-archive",
    `${rootPrefixOf(settings.mediaRoot)}${folderNameFor(spec)}/archive.sqlite3`,
    ...options,
    ...flag("--date-after", dateFrom),
    // gallery-dl's --date-before is exclusive; the UI's "To" day is inclusive.
    ...flag("--date-before", dateTo && nextDay(dateTo)),
    ...flag("--sleep-request", advanced.sleepRequest),
    ...flag("--sleep", advanced.sleep),
    ...flag("--sleep-429", advanced.sleep429),
    ...flag("-R", advanced.retries === RETRIES_DEFAULT ? undefined : advanced.retries?.toString()),
    ...flag("--limit-rate", advanced.limitRate),
    ...flag("--filesize-min", advanced.filesizeMin),
    ...flag("--filesize-max", advanced.filesizeMax),
    ...stops,
    ...flag("--range", advanced.range === undefined ? undefined : `1-${advanced.range}`),
    ...(advanced.writeMetadata ? ["--write-metadata"] : []),
    ...(advanced.noSkip ? ["--no-skip"] : []),
    ...flag("--proxy", advanced.proxy),
    "--no-colors",
    ...cookieFlags(spec.advanced.cookies ?? settings.cookies),
    ...(spec.simulate ? ["--simulate"] : []),
    url,
  ];
}

const pythonDate = (isoDate: string) => `datetime(${isoDate.split("-").map(Number).join(", ")})`;

function nextDay(isoDate: string): string {
  const [year, month, day] = isoDate.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

/**
 * gallery-dl chooses a folder once per post, before it knows the files. With photos and videos in one pass the folder
 * depends on the file, so its `directory` postprocessor makes it choose again for each one.
 */
function directoryFlags(layout: Layout, folder: string, media: StepMedia): string[] {
  const images = directoryFor(layout, folder, "images");
  const videos = directoryFor(layout, folder, "videos");
  if (media !== "all" || JSON.stringify(images) === JSON.stringify(videos)) {
    return ["-o", `directory=${JSON.stringify(media === "videos" ? videos : images)}`];
  }
  const byKind = { [`locals().get('extension') in (${VIDEO_EXTENSIONS})`]: videos, "": images };
  return ["-o", `directory=${JSON.stringify(byKind)}`, "-P", "directory"];
}

function directoryFor(layout: Layout, folder: string, media: "images" | "videos"): string[] {
  const type = media === "videos" ? "Video" : "Image";
  switch (layout.kind) {
    case "byType":
      return [folder, type];
    case "byTypeYear":
      // Videos stay flat, as in the existing year-grouped accounts and the layout previews.
      return media === "videos" ? [folder, type] : [folder, type, "{date:%Y}"];
    case "byMonth":
      return [folder, "{date:%Y-%m}"];
    case "flat":
      return [folder];
    case "custom":
      return [folder, ...layout.template];
  }
}

/**
 * One cheap `-j` call for the first item, to read the account's media count. It writes nothing and uses no archive.
 * TikTok lists the whole profile before its first item unless its own option says how far to go.
 */
export function probeArgv(spec: JobSpec, settings: Pick<Settings, "cookies">): string[] {
  const proxy = flag("--proxy", spec.advanced.proxy);
  const first = spec.site === "tiktok" ? ["-o", "extractor.tiktok.tiktok-range=1"] : [];
  const url = spec.site === "tiktok" ? `${targetUrl(spec)}/posts` : targetUrl(spec);
  return ["-j", "--range", "1", ...first, "--no-colors", ...cookieFlags(spec.advanced.cookies ?? settings.cookies), ...proxy, url];
}

export function cookieFlags(cookies: Settings["cookies"] | undefined): string[] {
  if (!cookies || cookies.browser === "none") return [];
  const profile = cookies.profile?.trim();
  return ["--cookies-from-browser", profile ? `${cookies.browser}:${profile}` : cookies.browser];
}

/** Flags that take no value; the token after one is the next argument, never its value. */
const SWITCHES = new Set(["--no-colors", "--simulate", "--no-skip", "--write-metadata", "--no-download"]);

/** PowerShell text for the command block: one flag per line, `\`` continuations. */
export function formatCommand(argv: string[], exe = "gallery-dl"): string {
  const lines = [exe];
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]!;
    const value = argv[index + 1];
    if (!token.startsWith("-")) {
      lines.push(`  ${quoteArg(token)}`);
    } else if (!SWITCHES.has(token) && value !== undefined && !value.startsWith("-")) {
      lines.push(`  ${token} ${quoteArg(value)}`);
      index++;
    } else {
      lines.push(`  ${token}`);
    }
  }
  return lines.join(" `\n");
}

function quoteArg(value: string): string {
  const isUrl = /^https?:\/\//i.test(value);
  if (!isUrl && /^[A-Za-z0-9_./:\\=,-]+$/.test(value)) return value;
  // Double quotes only where PowerShell would expand nothing inside them. It takes curly quotes for straight ones.
  if (!/["$`“”„]/.test(value) && (isUrl || value.includes("'"))) return `"${value}"`;
  return `'${value.replace(/['‘’‚‛]/g, "$&$&")}'`;
}

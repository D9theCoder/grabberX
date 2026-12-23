import { AT_ONCE_MAX } from "./at-once";
import type { Advanced, JobSpec, Layout, Settings, Step } from "./spec";
import { folderNameFor, siteDef, siteForUrl, VIDEO_EXTENSIONS } from "./sites";
import { cutoffOf, cutoffSiteOf, postFilterFlagsFor } from "./twitter-id";

type CommandSettings = Pick<Settings, "mediaRoot" | "cookies">;
type StepMedia = Step["label"];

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
function inOnePass(spec: JobSpec): boolean {
  const { range, abortAfterSkipped } = spec.advanced;
  if (spec.media !== "all" || range !== undefined) return false;
  return abortAfterSkipped === undefined || spec.postId !== undefined || (cutoffSiteOf(spec) !== null && cutoffOf(spec) !== undefined);
}

export function buildCommand(spec: JobSpec, settings: CommandSettings): Step[] {
  const labels: StepMedia[] = spec.media !== "all" ? [spec.media] : inOnePass(spec) ? ["all"] : ["images", "videos"];
  return labels
    .map((label) => withWorkers(spec, settings, { label, argv: argvFor(spec, settings, label) }));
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

const flag = (name: string, value: string | number | undefined) => (value ? [name, String(value)] : []);

function argvFor(spec: JobSpec, settings: CommandSettings, media: StepMedia): string[] {
  const site = siteDef(spec.site);
  const folder = folderNameFor(spec);
  const { advanced, postId, dateFrom, dateTo } = spec;
  const cutoffSite = postId ? null : cutoffSiteOf(spec);
  const cutoff = cutoffOf(spec);
  const onX = site.id === "x";
  return [
    "-d",
    rootOf(settings.mediaRoot),
    ...directoryFlags(spec.layout, folder, media),
    ...site.mediaOptions(media),
    "--download-archive",
    `${rootPrefixOf(settings.mediaRoot)}${folder}/archive.sqlite3`,
    // gallery-dl reads a site's options only under "extractor.": without it they are accepted and do nothing.
    ...flag("-o", site.supportsSize && advanced.imageSize !== "orig" ? `extractor.twitter.size=["${advanced.imageSize}"]` : ""),
    ...flag("-o", onX && advanced.retweets !== TWITTER_DEFAULTS.retweets ? `extractor.twitter.retweets=${advanced.retweets}` : ""),
    ...flag("-o", onX && advanced.replies !== TWITTER_DEFAULTS.replies ? `extractor.twitter.replies=${advanced.replies}` : ""),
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
    // Stop at the newest stored post before --filter drops other extensions, which would never count as skips.
    ...(cutoffSite && cutoff ? postFilterFlagsFor(cutoffSite, cutoff) : []),
    // -T stops child and parent extractors (Fapello, Pixiv, Reddit, ...); -A would only stop the child.
    ...flag("-T", postId ? undefined : advanced.abortAfterSkipped?.toString()),
    ...flag("--range", advanced.range === undefined ? undefined : `1-${advanced.range}`),
    ...(advanced.writeMetadata ? ["--write-metadata"] : []),
    ...(advanced.noSkip ? ["--no-skip"] : []),
    ...flag("--proxy", advanced.proxy),
    "--no-colors",
    ...cookieFlags(spec, settings),
    ...(spec.simulate ? ["--simulate"] : []),
    targetUrl(spec),
  ];
}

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

/** One cheap `-j` call for the first item, to read the account's media count. It writes nothing and uses no archive. */
export function probeArgv(spec: JobSpec, settings: Pick<Settings, "cookies">): string[] {
  const proxy = flag("--proxy", spec.advanced.proxy);
  return ["-j", "--range", "1", "--no-colors", ...cookieFlags(spec, settings), ...proxy, targetUrl(spec)];
}

function cookieFlags(spec: JobSpec, settings: Pick<Settings, "cookies">): string[] {
  const cookies = spec.advanced.cookies ?? settings.cookies;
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

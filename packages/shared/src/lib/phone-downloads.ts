import { identityStep } from "./account-id";
import { buildCommand, isTikTokStep, tiktokStep } from "./command";
import { canWalk, coverOfWalks, stopOf, walkKey, walkSteps, withoutStop, withPoint } from "./phone-walk";
import type { Cover, Walk } from "./phone-walk";
import { isOnePostRun, isPostLinkRun } from "./shared-link";
import { folderNameFor } from "./sites";
import { choiceOf, chosenContent, takesPosts } from "./stories";
import { isSameTake, mediaChoiceOf, takeAfter, withTake } from "./update-take";
import { asksForFolderName, siteOfSpec } from "./site-split";
import type { JobSpec, SiteId, Step } from "./spec";
import { archiveTipFromEntries, checkpointFromIso, cutoffOf, cutoffSiteOf, isDateCutoff, minPostId, tipForSpec } from "./twitter-id";
import { asksForAllOf, isWholeAccountRun } from "./whole-run";

/** What a phone that downloads by itself and the PC tell each other, and how the phone builds its downloads (ADR-36). */

/** An account on the PC, as a phone needs it to carry on from where the PC is. */
export interface PhoneAccount {
  folder: string;
  /** Changes when the account's archive does. */
  stamp: string;
  paused: boolean;
  /** How the PC would update it now; null when it can't tell. */
  spec: JobSpec | null;
}

/**
 * How one part of a file went. `had`: the PC has this very file. `kept`: it has another one by that name. `deleted`: it
 * was deleted on the PC, and stays so. After any of them the phone is done with the file.
 */
export type PhoneFileAnswer = { done: false; have: number } | { done: true; result: "added" | "had" | "kept" | "deleted" };

/** Pixiv needs a login gallery-dl makes on a PC. */
export const PHONE_SITES: readonly SiteId[] = ["x", "instagram", "tiktok", "bluesky", "reddit", "url"];

/** The sites a phone signs in to itself. */
export const PHONE_SIGN_IN: Partial<Record<SiteId, string>> = { x: "X", instagram: "Instagram", tiktok: "TikTok" };
/** Shows an account's posts and stories to anyone; signed in, a phone gets those that only followers or adults see too. */
export const signInIsOptional = (site: SiteId): boolean => site === "tiktok";

/** Where the phone keeps things, as its own code names them. */
export interface PhoneDirs {
  root: string;
  archives: string;
  parts: string;
}

/** A step's arguments on the phone, for a file that goes to `folder`. */
function phoneArgv(step: Step, spec: JobSpec, folder: string, dirs: PhoneDirs): string[] {
  const own = [...identityStep(isTikTokStep(step) ? tiktokStep(step, spec) : step, spec).argv];
  own[own.indexOf("--download-archive") + 1] = `${dirs.archives}/${folder}.sqlite3`;
  // File names as the PC's Windows allows them: the same file has the same name on both.
  const names = ["-o", "path-restrict=windows", "-o", "path-strip=windows"];
  // Instagram has a video in parts too, which only yt-dlp can join. Without it each one fails first, and then the whole
  // video is taken all the same.
  if (siteOfSpec(spec) === "instagram") names.push("-o", "extractor.instagram.videos=merged");
  own.splice(own.length - 1, 0, ...names, "-o", `downloader.part-directory=${JSON.stringify(dirs.parts)}`);
  return own;
}

const onPhone = (spec: JobSpec): JobSpec => {
  const { parallel: _parallel, ...advanced } = spec.advanced;
  return { ...spec, advanced: { ...advanced, cookies: { browser: "none" }, writeMetadata: false } };
};

/**
 * gallery-dl's arguments for each step on a phone: the PC's own, but for where things go. The archive and unfinished
 * files stay in the app's storage even when the files themselves go where the phone's gallery sees them.
 */
export function phoneSteps(spec: JobSpec, dirs: PhoneDirs): string[][] {
  const own = onPhone(spec);
  return buildCommand(own, { mediaRoot: dirs.root, cookies: own.advanced.cookies }).map((step) => phoneArgv(step, spec, folderNameFor(spec), dirs));
}

/** What an earlier download on the phone says about where the next one starts. Newest first, of one account. */
export interface PhoneRunBefore {
  spec: JobSpec;
  status: string;
  saved: number;
  /** Files and posts that failed. */
  failed?: number;
  /** The PC has it, so the PC's own plan counts it already. */
  synced: boolean;
  /** Unix milliseconds; 0 or left out when it never began. */
  startedAt?: number;
}

/** The last download after which the phone's archive had every post there was; false when one since left some out. */
function caughtUp(runs: readonly PhoneRunBefore[], target: JobSpec): PhoneRunBefore | false | null {
  let finished: PhoneRunBefore | null = null;
  for (const run of runs) {
    if (run.spec.simulate || !takesPosts(run.spec)) continue;
    // The folder's one account, whatever it was called then.
    const covers = asksForAllOf({ ...run.spec, site: target.site, account: target.account }, target);
    if (run.status === "done" && isWholeAccountRun(run.spec) && covers) {
      finished ??= run;
      if (run.spec.advanced.abortAfterSkipped === undefined) return finished;
      // It stopped at files that were here, so what was missing under them still is.
      continue;
    }
    // It saved the newest posts and stopped before the ones under them: stopping at files already here would skip those.
    if (run.saved > 0) return false;
  }
  return finished;
}

/** Whether an earlier download left posts out under the ones it saved, so "Stop when caught up" would never get to them. */
export const hasGap = (runs: readonly PhoneRunBefore[], target: JobSpec): boolean => caughtUp(runs, target) === false;

/** "Stop when caught up": how many files in a row that are here already end an update of a site in no known order. */
const CAUGHT_UP_AFTER = 20;

/** All that says how far an account's folder on this phone is complete. */
export interface PhoneKnown {
  /** How the PC would update it. */
  plan: JobSpec | null;
  /** Whether the PC has the account at all: its files are in the phone's archive then, also those from above a gap. */
  onPc: boolean;
  /** The phone's downloads into the folder, newest first. */
  runs: readonly PhoneRunBefore[];
  /** How far its walks down the account's list got, newest first. */
  walks: readonly Walk[];
  /** What its archive holds. Only read when `needsArchive` says so. */
  entries?: readonly string[];
}

/** From before downloads kept how far they got: complete up to the newest file, but no later than the last whole download began. */
function coverOfRuns(spec: JobSpec, { runs, entries }: PhoneKnown): Cover | null {
  const site = cutoffSiteOf(spec);
  const last = caughtUp(runs, spec);
  // On a site that goes by time only the phone's clock would say how far, and that can be days off.
  if (!site || !last || isDateCutoff(site)) return null;
  // Until 1.2.34 a TikTok post that couldn't be read left a download that ended well. Nobody knows which it was.
  if (site === "tiktok" && runs.some((run) => run.status === "done" && takesPosts(run.spec) && !run.spec.simulate && (run.failed ?? 0) > 0)) return null;
  const began = last.startedAt ? checkpointFromIso(site, new Date(last.startedAt).toISOString()) : undefined;
  const newest = tipForSpec(spec, archiveTipFromEntries(entries ?? []));
  // Both have to agree: the clock may have been wrong, and the archive can hold files from elsewhere.
  const upTo = newest && (minPostId(newest, began) ?? newest);
  return upTo === undefined ? null : { upTo, holes: [], missed: [] };
}

/**
 * What a whole download of a phone says of the newest post, once its files are on the PC. The archive there can hold newer
 * ones by then, from a download of the PC's own that was cut off, and nothing is known of the posts under those.
 */
export const newestOfPhoneRun = (spec: JobSpec, newest: string | undefined, startedAt: string): string | undefined => {
  const site = cutoffSiteOf(spec);
  return newest && site ? minPostId(newest, checkpointFromIso(site, startedAt)) : newest;
};

/** Whether where to stop can only be told from the account's archive, which can be long. */
export const needsArchive = (spec: JobSpec, { onPc, runs, walks }: PhoneKnown): boolean =>
  canWalk(spec) && !onPc && !isDateCutoff(cutoffSiteOf(spec)) && coverOfWalks(spec, walks) === undefined && Boolean(caughtUp(runs, spec));

function coverOf(spec: JobSpec, known: PhoneKnown): Cover | null {
  const own = coverOfWalks(spec, known.walks);
  const { plan } = known;
  // The PC's point is about what it takes itself: photos alone say nothing of the videos.
  const point = plan && asksForAllOf({ ...plan, account: spec.account }, spec) ? cutoffOf(plan) : undefined;
  return withPoint(own === undefined && !known.onPc ? coverOfRuns(spec, known) : (own ?? null), point);
}

const HOUR_MS = 3_600_000;

/** A download as the phone's own code takes it. */
export interface PhoneJobSteps {
  spec: JobSpec;
  steps: string[][];
  /** What is kept of how far it gets, for the next one; null when it says nothing of the account. */
  walk: Walk | null;
  walkKey?: string;
}

/**
 * How a download on the phone is done. `update`: it takes what is new, however the spec says to stop. Any other goes by its
 * spec, but one that is to stop at what is here already stops where nothing is missing, and not at the first files it knows.
 */
export function phoneJob(asked: JobSpec, dirs: PhoneDirs, known: PhoneKnown, update = false, now = Date.now()): PhoneJobSteps {
  const plainSteps = (spec: JobSpec): PhoneJobSteps => ({ spec, steps: phoneSteps(spec, dirs), walk: null });
  const stops = update || asked.advanced.abortAfterSkipped !== undefined || cutoffOf(asked) !== undefined;
  if (!takesPosts(asked) || isOnePostRun(asked)) return plainSteps(asked);
  if (cutoffSiteOf(asked) === null) {
    if (!update) return plainSteps(asked);
    const own = known.runs.filter((run) => !known.plan || !run.synced);
    const last = caughtUp(own, asked);
    // The PC's plan says the same for its own downloads.
    const isCaughtUp = known.plan ? last !== false && known.plan.advanced.abortAfterSkipped !== undefined && asksForAllOf({ ...known.plan, account: asked.account }, asked) : Boolean(last);
    const free = withoutStop(asked);
    return plainSteps(isCaughtUp ? { ...free, advanced: { ...free.advanced, abortAfterSkipped: CAUGHT_UP_AFTER } } : free);
  }
  const cover = coverOf(asked, known);
  // A window of dates that was asked for once goes by its spec, and says nothing of the rest.
  const isWindow = !update && Boolean(asked.dateFrom || asked.dateTo);
  const spec = stops && !isWindow ? stopOf(asked, cover) : asked;
  if (!canWalk(asked) || isWindow) return plainSteps(spec);
  const own = onPhone(asked);
  const folder = folderNameFor(asked);
  const { steps, walk } = walkSteps(own, cover, folder, { mediaRoot: dirs.root, cookies: own.advanced.cookies }, Math.floor(now / HOUR_MS), !stops, cover !== null || known.onPc || known.runs.some((run) => run.saved > 0));
  const argvs = steps.map(({ step, of, order }) => [...(order ? ["--grabberx", JSON.stringify(order)] : []), ...phoneArgv(step, of, folder, dirs)]);
  return { spec, steps: argvs, walk, walkKey: walkKey(walk) };
}

/** Whether a step reads stories or highlights alone, by their own mark in the archive (`storyArchivePrefix`). As `isStory` in Downloads.kt. */
const isStoryStep = (argv: readonly string[]): boolean => argv.some((arg) => arg.includes(".archive-prefix=") && arg.endsWith("story_"));

/**
 * The steps of an update that say whether there is anything new, for a check that downloads nothing. A post whose files
 * failed before is left out: the update tries it again, but it is no news.
 */
export function phoneCheckSteps(asked: JobSpec, dirs: PhoneDirs, known: PhoneKnown, now = Date.now()): { steps: string[][]; stories: boolean[] } {
  const { steps, walk } = phoneJob(asked, dirs, known, true, now);
  const own = steps.filter((_, at) => walk?.orders[at]?.role !== "post");
  return { steps: own, stories: own.map(isStoryStep) };
}

/** The PC's plan with what was chosen on the phone since, of which the PC hasn't heard yet. */
function withNews(plan: JobSpec, runs: readonly PhoneRunBefore[]): JobSpec {
  const usual = { content: choiceOf(plan), media: mediaChoiceOf(plan) };
  const now = takeAfter(usual, runs.filter((run) => !run.synced).map((run) => run.spec));
  return isSameTake(usual, now) ? plan : withTake(plan, now);
}

/**
 * What an update of one account on the phone takes: the PC's own plan for it, or, for an account only the phone has, the
 * latest download's settings. Where it stops is for `phoneJob` to say. Null when there is nothing to go by.
 */
export function phoneUpdateSpec(plan: JobSpec | null, runs: readonly PhoneRunBefore[]): JobSpec | null {
  // One that got nothing may have asked for the folder's name, where that isn't the account's.
  const mistaken = (run: PhoneRunBefore) => run.status === "failed" && run.saved === 0 && asksForFolderName(run.spec) && runs.some((other) => !asksForFolderName(other.spec));
  const ownRuns = runs.filter((run) => !mistaken(run) && !run.spec.simulate && !isOnePostRun(run.spec));
  const own = ownRuns.map((run) => run.spec);
  // A download of stories alone says nothing about its posts.
  const id = own[0] && own.find((spec) => spec.accountId !== undefined && spec.site === own[0]!.site && spec.account.toLowerCase() === own[0]!.account.toLowerCase())?.accountId;
  const model = own.find(takesPosts) ?? own[0];
  const latest = model && withTake(model, { content: chosenContent(own), media: mediaChoiceOf(model) });
  // Where only posts by their id are on record, they still name the account.
  const post = runs.find((run) => !run.spec.simulate && !isPostLinkRun(run.spec))?.spec;
  const base = (plan && withNews(plan, ownRuns)) ?? latest ?? (post && { ...post, media: "all" });
  if (!base) return null;
  const { advanced } = withoutStop({ ...base, advanced: { ...base.advanced, noSkip: false } });
  // An address on the PC's own network, or of the PC itself.
  if (plan) delete advanced.proxy;
  else delete advanced.range;
  const spec: JobSpec = { ...base, simulate: false, advanced };
  if (!plan && id !== undefined) spec.accountId = id;
  delete spec.postId;
  // Dates in the PC's plan are the limit set for the account.
  if (!plan) {
    delete spec.dateFrom;
    delete spec.dateTo;
  }
  return spec;
}

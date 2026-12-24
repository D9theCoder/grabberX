import { identityStep } from "./account-id";
import { buildCommand, isTikTokStep, tiktokStep } from "./command";
import { isOnePostRun, isPostLinkRun } from "./shared-link";
import { folderNameFor } from "./sites";
import { choiceOf, chosenContent, takesPosts } from "./stories";
import { isSameTake, mediaChoiceOf, takeAfter, withTake } from "./update-take";
import { asksForFolderName, siteOfSpec } from "./site-split";
import type { JobSpec, SiteId } from "./spec";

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

/**
 * gallery-dl's arguments for each step on a phone: the PC's own, but for where things go. The archive and unfinished
 * files stay in the app's storage even when the files themselves go where the phone's gallery sees them.
 */
export function phoneSteps(spec: JobSpec, dirs: PhoneDirs): string[][] {
  const advanced = { ...spec.advanced, cookies: { browser: "none" as const }, writeMetadata: false };
  delete advanced.parallel;
  const folder = folderNameFor(spec);
  return buildCommand({ ...spec, advanced }, { mediaRoot: dirs.root, cookies: advanced.cookies }).map((step) => {
    const own = [...identityStep(isTikTokStep(step) ? tiktokStep(step, folder) : step, spec).argv];
    own[own.indexOf("--download-archive") + 1] = `${dirs.archives}/${folder}.sqlite3`;
    // File names as the PC's Windows allows them: the same file has the same name on both.
    const names = ["-o", "path-restrict=windows", "-o", "path-strip=windows"];
    // Instagram has a video in parts too, which only yt-dlp can join. Without it each one fails first, and then the whole
    // video is taken all the same.
    if (siteOfSpec(spec) === "instagram") names.push("-o", "extractor.instagram.videos=merged");
    own.splice(own.length - 1, 0, ...names, "-o", `downloader.part-directory=${JSON.stringify(dirs.parts)}`);
    return own;
  });
}

/** What an earlier download on the phone says about where the next one starts. Newest first, of one account. */
export interface PhoneRunBefore {
  spec: JobSpec;
  status: string;
  saved: number;
  /** The PC has it, so the PC's own plan counts it already. */
  synced: boolean;
}

const isWhole = (spec: JobSpec) => !spec.simulate && !isOnePostRun(spec) && !spec.dateFrom && !spec.dateTo && spec.advanced.range === undefined;

/** Whether the phone's archive has every post there was up to the last download that read the whole account. */
function caughtUp(runs: readonly PhoneRunBefore[], target: JobSpec): boolean | null {
  let finished: true | null = null;
  for (const run of runs) {
    if (run.spec.simulate || !takesPosts(run.spec)) continue;
    const covers = run.spec.media === "all" || run.spec.media === target.media;
    if (run.status === "done" && isWhole(run.spec) && covers) {
      if (run.spec.advanced.abortAfterSkipped === undefined) return true;
      // It stopped at files that were here, so what was missing under them still is.
      finished = true;
      continue;
    }
    // It saved the newest posts and stopped before the ones under them: stopping at files already here would skip those.
    if (run.saved > 0) return false;
  }
  return finished;
}

/** Whether an earlier download left posts out under the ones it saved, so "Stop when caught up" would never get to them. */
export const hasGap = (runs: readonly PhoneRunBefore[], target: JobSpec): boolean => caughtUp(runs, target) === false;

/** "Stop when caught up": how many files in a row that are here already end an update. */
const CAUGHT_UP_AFTER = 20;

/** The PC's plan with what was chosen on the phone since, of which the PC hasn't heard yet. */
function withNews(plan: JobSpec, runs: readonly PhoneRunBefore[]): JobSpec {
  const usual = { content: choiceOf(plan), media: mediaChoiceOf(plan) };
  const now = takeAfter(usual, runs.filter((run) => !run.synced).map((run) => run.spec));
  return isSameTake(usual, now) ? plan : withTake(plan, now);
}

/**
 * An update of one account on the phone: the PC's own plan for it, or, for an account only the phone has, the latest
 * download's settings. Null when there is nothing to go by.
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
  const advanced = { ...base.advanced, noSkip: false };
  if (plan) {
    // An address on the PC's own network, or of the PC itself.
    delete advanced.proxy;
    if (hasGap(runs.filter((run) => !run.synced), base)) delete advanced.abortAfterSkipped;
  } else {
    delete advanced.range;
    delete advanced.sincePostId;
    delete advanced.sinceTime;
    if (caughtUp(runs, base)) advanced.abortAfterSkipped = CAUGHT_UP_AFTER;
    else delete advanced.abortAfterSkipped;
  }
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

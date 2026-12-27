/** How far down an account a download has to look, from what the folder's runs did. Pure. */
import type { HistoryGap } from "@grabberx/shared/lib/gallery";
import { isOnePostRun } from "@grabberx/shared/lib/shared-link";
import { siteOfSpec } from "@grabberx/shared/lib/site-split";
import type { JobSpec, Run } from "@grabberx/shared/lib/spec";
import { takesPosts } from "@grabberx/shared/lib/stories";
import { checkpointFromIso, cutoffOf, cutoffSiteOf, isDateCutoff, minPostId, tipForSpec } from "@grabberx/shared/lib/twitter-id";
import type { ArchiveTip } from "@grabberx/shared/lib/twitter-id";

/** A real run of the account as a whole: not a preview, one post, the newest files or a date window. Of what, is another matter. */
export function isWholeAccountRun(spec: JobSpec): boolean {
  const { simulate, dateFrom, dateTo, advanced } = spec;
  const narrowed = advanced.range !== undefined || dateFrom !== undefined || dateTo !== undefined;
  return !simulate && !isOnePostRun(spec) && !narrowed;
}

function sameAccount(a: JobSpec, b: JobSpec): boolean {
  if (a.site !== b.site) return false;
  return a.site === "url" ? a.account === b.account : a.account.toLowerCase() === b.account.toLowerCase();
}

/** Whether `spec` takes every kind of file and post that `target` wants. */
function asksForAllOf(spec: JobSpec, target: JobSpec): boolean {
  if (!sameAccount(spec, target) || (spec.media !== "all" && spec.media !== target.media)) return false;
  const [own, wanted] = [spec.advanced, target.advanced];
  if ([own.filesizeMin, own.filesizeMax].some(Boolean) && (own.filesizeMin !== wanted.filesizeMin || own.filesizeMax !== wanted.filesizeMax)) return false;
  return target.site !== "x" || (!(wanted.retweets && !own.retweets) && !(wanted.replies && !own.replies));
}

/** The record of a run that was cut off with the app never got to say what it had saved. */
const mayHaveSaved = (run: Run) => run.counts.saved > 0 || (run.status === "interrupted" && run.startedAt !== undefined);

function checkpointOf({ newestPostId, startedAt }: Run, target: JobSpec): string | undefined {
  const site = cutoffSiteOf(target);
  return newestPostId ?? (site && startedAt ? checkpointFromIso(site, startedAt) : undefined);
}

interface Coverage {
  /** A run saved newer posts and left some under them out, and none has got them since. */
  gap: boolean;
  /** Nothing is missing at or below this point: the last run without a gap got there. */
  since?: string;
  /** Without such a run on record, the point the first run over the gap was given. It may only bear out a later run. */
  given?: string;
  /** The last run after which nothing was missing. */
  base?: Run;
  /** What to remember of the gap once the runs in `doomed` are gone. */
  keep?: HistoryGap;
}

function coverageOf(runs: readonly Run[], target: JobSpec, kept?: HistoryGap, doomed?: ReadonlySet<string>): Coverage {
  let now: Coverage = { gap: false };
  let waiting = kept;
  const reopen = () => {
    now = { gap: true, since: waiting?.since, keep: waiting };
    waiting = undefined;
  };
  for (const run of [...runs].reverse()) {
    if (waiting && !(Date.parse(run.startedAt ?? "") <= Date.parse(waiting.at))) reopen();
    const cutoff = cutoffOf(run.spec);
    const below = now.since ?? now.given;
    // Over a gap, a run that stops at files it has, or above the gap, ends well and has filled nothing. A TikTok run that wasn't
    // sure of the list's end leaves one too, below all it saved, and says so with a newest post of 0.
    const filled = (!now.gap && now.since !== "0") || (run.spec.advanced.abortAfterSkipped === undefined && (cutoff === undefined || (below !== undefined && BigInt(cutoff) <= BigInt(below))));
    if (filled && (run.status === "done" || run.sawAll) && isWholeAccountRun(run.spec) && asksForAllOf(run.spec, target)) {
      now = { gap: false, since: checkpointOf(run, target), base: run };
    } else if (mayHaveSaved(run)) {
      const given = now.gap || now.base ? now.given : asksForAllOf(run.spec, target) ? cutoff : undefined;
      const keep = doomed?.has(run.id) ? { at: run.startedAt ?? "", ...(now.since ? { since: now.since } : {}) } : now.keep;
      now = { ...now, gap: true, given, keep };
    }
  }
  if (waiting) reopen();
  return now;
}

/**
 * The folder's runs that could have put posts of `target`'s site in its archive, in the order they come. One that took
 * only stories says nothing about the posts.
 */
const runsLike = (target: JobSpec, runs: readonly Run[]) => runs.filter((run) => !run.spec.simulate && takesPosts(run.spec) && siteOfSpec(run.spec) === siteOfSpec(target));

export interface StopPoint {
  /** Nothing is missing below the newest saved post, so the first files that are here already end the download. */
  caughtUp: boolean;
  cutoff?: string;
}

/** `runs`: all of the folder's, newest first. `gap`: what `gallery.json` keeps of runs that are no longer among them. */
export function stopPoint(target: JobSpec, runs: readonly Run[], { archiveTip, gap: kept }: { archiveTip?: ArchiveTip; gap?: HistoryGap } = {}): StopPoint {
  const own = runsLike(target, runs);
  const { gap, since, base } = coverageOf(own, target, kept);
  const site = cutoffSiteOf(target);
  const newest = tipForSpec(target, archiveTip);
  // Some files were saved above the gap, so the newest one says nothing about those under it.
  if (gap) return { caughtUp: false, cutoff: site !== null ? since && minPostId(newest, since) : undefined };
  // On TikTok that run says itself how far the list was seen to, which with photos only can be far above the newest saved
  // one, and with several downloads at once below it. Without anything in the archive the folder was emptied.
  if (base && site === "tiktok" && newest) return { caughtUp: base.newestPostId !== "0", cutoff: base.newestPostId ?? newest };
  if (base) return { caughtUp: true, cutoff: newest ?? (site && isDateCutoff(site) ? since : undefined) };
  // No run is on record, or all of them only met files that were here: the archive came from elsewhere and is whole.
  const trusted = own.length === 0 || (newest !== undefined && own.some((run) => run.counts.skipped > 0));
  return trusted ? { caughtUp: true, cutoff: newest } : { caughtUp: false };
}

/** What `gallery.json` has to keep when the runs in `doomed` leave the history. */
export function gapToKeep(runs: readonly Run[], doomed: ReadonlySet<string>, kept?: HistoryGap): HistoryGap | undefined {
  const target = runs.find((run) => !run.spec.simulate && takesPosts(run.spec) && !isOnePostRun(run.spec))?.spec;
  if (target) return coverageOf(runsLike(target, runs), target, kept, doomed).keep;
  // Single posts only: whatever the account has besides them was never asked for.
  const last = runs.find((run) => doomed.has(run.id) && !run.spec.simulate && takesPosts(run.spec) && mayHaveSaved(run));
  return last ? { at: last.startedAt ?? "" } : kept;
}

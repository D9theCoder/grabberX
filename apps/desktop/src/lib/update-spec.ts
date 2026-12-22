import { createDefaultSpec } from "@grabberx/shared/lib/spec";
import { healthOf } from "@grabberx/shared/lib/account-health";
import type { ActionResult, Advanced, JobSpec, Layout, LibraryEntry, Run, Settings, SiteId } from "@grabberx/shared/lib/spec";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { parseJobSpec } from "@grabberx/shared/lib/spec-schema";
import { isPostLinkRun } from "@grabberx/shared/lib/shared-link";
import { folderNameFor, siteForUrl, validateAccount } from "@grabberx/shared/lib/sites";
import { checkpointFromIso, cutoffSetting, cutoffSiteOf, isDateCutoff, minPostId, tipForSpec } from "@grabberx/shared/lib/twitter-id";
import type { ArchiveTip } from "@grabberx/shared/lib/twitter-id";
import { CAUGHT_UP_AFTER, runsOfSource, siteOfSource } from "@/lib/folder-source";
import type { FolderSource } from "@/lib/folder-source";
import { compareRunIds } from "@/lib/run-order";

export interface UpdatePlan {
  spec: JobSpec;
  /** Set when no run named the account, so it was read off the folder's name. */
  assumedSite?: SiteId;
}

export interface UpdateAccountData {
  runId: string;
  assumedSite?: SiteId;
}

export interface UpdateSkip {
  folder: string;
  reason: string;
}

export interface UpdateAssumed {
  folder: string;
  site: SiteId;
}

export interface UpdateAllResult {
  started: number;
  skipped: UpdateSkip[];
  assumed: UpdateAssumed[];
}

/** Windows folder names are case-insensitive; the queue compares folders the same way. */
export function folderKey(folder: string): string {
  return process.platform === "win32" ? folder.toLowerCase() : folder;
}

/**
 * The folder's runs, newest first. An id holds the local time, which goes back an hour in autumn and jumps on a
 * journey, so runs that all have a start time go by that. Queued runs have none, and then the id decides for all.
 */
export function runsForFolder(folder: string, runs: readonly Run[]): Run[] {
  const own = runs.filter((run) => !run.folderRetired && folderKey(folderNameFor(run.spec)) === folderKey(folder));
  const started = new Map(own.map((run) => [run.id, Date.parse(run.startedAt ?? "")]));
  const timed = [...started.values()].every(Number.isFinite);
  return own.sort((a, b) => (timed ? started.get(b.id)! - started.get(a.id)! : 0) || compareRunIds(a.id, b.id));
}

/** Every folder's runs by `folderKey`, so a page with many accounts reads the history once. */
export function groupRunsByFolder(runs: readonly Run[]): Map<string, Run[]> {
  const groups = new Map<string, Run[]>();
  for (const run of runs) {
    // A deleted account's runs under a name another folder has taken since (`Run.folderRetired`).
    if (run.folderRetired) continue;
    const key = folderKey(folderNameFor(run.spec));
    const group = groups.get(key);
    if (group) group.push(run);
    else groups.set(key, [run]);
  }
  return groups;
}

/** A new run's layout: the latest real run's, else the folder's on disk, else by type. */
export function resolveLayout(folder: string, runs: readonly Run[], onDisk: Layout | null): Layout {
  const latest = runsForFolder(folder, runs).find((run) => !run.spec.simulate);
  return latest?.spec.layout ?? onDisk ?? { kind: "byType" };
}

/** A real run of the account as a whole: not a preview, one post, the newest files or a date window. */
function isWholeAccountRun(spec: JobSpec): boolean {
  const { simulate, postId, dateFrom, dateTo, advanced } = spec;
  const narrowed = advanced.range !== undefined || dateFrom !== undefined || dateTo !== undefined;
  return !simulate && !postId && !isPostLinkRun(spec) && !narrowed;
}

/**
 * Adds the latest run's time, site and state to a Library entry. Up to date means its latest real run covered
 * the whole account and finished without failures, and nothing is running.
 */
export function enrichLibraryEntry(
  entry: LibraryEntry,
  runs: readonly Run[],
  activeRuns: readonly Run[] = [],
): LibraryEntry {
  const key = folderKey(entry.folder);
  const hasActive = activeRuns.some((run) => isActiveStatus(run.status) && folderKey(folderNameFor(run.spec)) === key);
  const history = runsForFolder(entry.folder, runs);
  const latest = history.find((run) => !run.spec.simulate);
  const latestAny = latest ?? history[0];
  // A single post's link says nothing about the account, so its site counts only when there is nothing else.
  const accountRuns = history.filter((run) => !isPostLinkRun(run.spec));
  const sited = accountRuns.find((run) => !run.spec.simulate) ?? accountRuns[0];
  const site = sited?.spec.site ?? (latestAny ? (siteForUrl(latestAny.spec.account)?.id ?? "url") : undefined);
  const lastRunAt = newerIso(entry.lastRunAt, latest?.endedAt ?? latest?.startedAt);
  const health = latest && healthOf(latest, isWholeAccountRun(latest.spec));

  return {
    ...entry,
    ...(lastRunAt ? { lastRunAt } : {}),
    ...(site ? { site } : {}),
    ...(latest ? { lastRunStatus: latest.status } : {}),
    lastRunFailed: latest !== undefined && (latest.status === "failed" || latest.counts.failed > 0),
    ...(health ? { health } : {}),
    upToDate: !hasActive && latest?.status === "done" && latest.counts.failed === 0 && isWholeAccountRun(latest.spec),
  };
}

function newerIso(a: string | undefined, b: string | undefined): string | undefined {
  if (!a || !b) return a || b;
  const [ta, tb] = [Date.parse(a), Date.parse(b)];
  if (Number.isNaN(ta)) return b;
  if (Number.isNaN(tb)) return a;
  return tb >= ta ? b : a;
}

/** True when `run` walked the whole feed for everything `target` wants, leaving no older backlog. */
function isCompleteRun(run: Run, target: JobSpec): boolean {
  if (run.status !== "done" || !isWholeAccountRun(run.spec)) return false;
  if (run.spec.media !== "all" && run.spec.media !== target.media) return false;
  if (target.site !== "x") return true;
  const { retweets, replies } = run.spec.advanced;
  return !(target.advanced.retweets && !retweets) && !(target.advanced.replies && !replies);
}

/**
 * A Library "Update": the latest run's preferences without its one-off parts (preview, --range, dates,
 * --no-skip), plus a cutoff so it fetches only new posts.
 */
export function buildUpdateSpec(
  folder: string,
  entry: LibraryEntry,
  runs: readonly Run[],
  settings: Settings,
  /**
   * `archiveTip`: the newest post IDs already stored in the folder's `archive.sqlite3`. `from`: whose folder it is
   * (`settleFolderSources`). Every caller that can start or offer an update passes it: run history alone can't tell.
   */
  options: { archiveTip?: ArchiveTip; from?: FolderSource } = {},
): ActionResult<UpdatePlan> {
  const { archiveTip, from } = options;
  const all = runsForFolder(folder, runs);
  const history = runsOfSource(all.filter((run) => !isPostLinkRun(run.spec)), from?.source);
  // Without this, a folder such as instagram_posts would be guessed to be an X account of that name.
  if (all.length > 0 && all.every((run) => isPostLinkRun(run.spec))) {
    return { ok: false, error: `Only single posts are saved in ${folder}, so there is nothing to update.` };
  }
  const realRuns = history.filter((run) => !run.spec.simulate);
  // A preview never downloads, but it is still the best record of where the account lives.
  const previous = realRuns[0] ?? history[0];

  if (!previous) {
    // Only a folder that says nothing at all is taken for X, as an imported one was before grabberX kept archives.
    const nothingKnown = !from || (from.sites.length === 0 && !from.unnamed);
    const guessed = nothingKnown ? validateAccount("x", folder) : null;
    const source = guessed?.ok ? { site: "x" as const, account: guessed.account } : from?.source;
    if (!source?.account) {
      return {
        ok: false,
        error: `grabberX doesn't know which site ${folder} came from. Download it once from the Download page first.`,
      };
    }
    const onDisk: Layout = entry.layout === "unknown" ? { kind: "byType" } : { kind: entry.layout };
    const own: JobSpec = { ...createDefaultSpec(settings), site: source.site, account: source.account, layout: onDisk };
    const base = folderKey(folderNameFor(own)) === folderKey(folder) ? own : { ...own, folder };
    const assumed = guessed?.ok || from?.guessed ? siteOfSource(source) : undefined;
    return carriedOver(base, { caughtUp: true, cutoff: tipForSpec(base, archiveTip) }, assumed);
  }

  const next = (caughtUp: boolean, cutoff?: string) => carriedOver(previous.spec, { caughtUp, cutoff });
  if (previous.spec.simulate) return next(false);

  const cutoffSite = cutoffSiteOf(previous.spec);
  const archiveId = tipForSpec(previous.spec, archiveTip);
  const completeIndex = realRuns.findIndex((run) => isCompleteRun(run, previous.spec));

  if (completeIndex === 0) {
    // Latest real run finished cleanly across all steps: the archive tip is consistent for every media type.
    // Sites without ids in the archive stop at the time that run started instead.
    const { startedAt } = previous;
    const sinceDate =
      cutoffSite && isDateCutoff(cutoffSite) && startedAt ? checkpointFromIso(cutoffSite, startedAt) : undefined;
    return next(true, archiveId ?? sinceDate);
  }

  if (completeIndex > 0) {
    // An earlier full run completed, followed by one or more failed/stopped/limited runs. If none of those
    // wrote anything, the archive tip is still consistent.
    if (!realRuns.slice(0, completeIndex).some((run) => run.counts.saved > 0)) return next(true, archiveId);
    // A failed run saved some files (e.g. Step 1 images before Step 2 videos failed), so the archive tip
    // may be ahead of videos. Bound the retry by the last completed run's checkpoint instead of walking all
    // history, and leave -T off so Step 1 doesn't stop before reaching that checkpoint.
    const { newestPostId, startedAt } = realRuns[completeIndex]!;
    const checkpoint =
      newestPostId ?? (cutoffSite && startedAt ? checkpointFromIso(cutoffSite, startedAt) : undefined);
    return next(false, cutoffSite !== null && checkpoint ? minPostId(archiveId, checkpoint) : undefined);
  }

  // No completed run is in history. If every grabberX run on this folder saved nothing and only skipped
  // files already in archive.sqlite3 (e.g. an imported folder whose first Update hit a rate limit), trust
  // the archive tip so it recovers instead of spiraling into full-history walks.
  const onlySkippedExisting =
    archiveId !== undefined &&
    realRuns.every((run) => run.counts.saved === 0) &&
    realRuns.some((run) => run.counts.skipped > 0);
  return onlySkippedExisting ? next(true, archiveId) : next(false);
}

function carriedOver(
  base: JobSpec,
  stop: { caughtUp: boolean; cutoff?: string },
  assumedSite?: SiteId,
): ActionResult<UpdatePlan> {
  const advanced: Advanced = { ...base.advanced, noSkip: false };
  delete advanced.range;
  delete advanced.abortAfterSkipped;
  delete advanced.sincePostId;
  delete advanced.sinceTime;
  if (stop.caughtUp) advanced.abortAfterSkipped = CAUGHT_UP_AFTER;
  if (cutoffSiteOf(base) !== null && stop.cutoff) Object.assign(advanced, cutoffSetting(base, stop.cutoff));

  const spec: JobSpec = { ...base, simulate: false, advanced };
  delete spec.postId;
  delete spec.dateFrom;
  delete spec.dateTo;

  const parsed = parseJobSpec(spec);
  if (!parsed.ok) return parsed;
  return { ok: true, data: assumedSite ? { spec: parsed.data, assumedSite } : { spec: parsed.data } };
}

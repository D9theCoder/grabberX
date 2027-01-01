import { createDefaultSpec } from "@grabberx/shared/lib/spec";
import { healthOf, storyErrorOf } from "@grabberx/shared/lib/account-health";
import type { AccountSource, HistoryGap } from "@grabberx/shared/lib/gallery";
import type { ActionResult, Advanced, Content, JobSpec, Layout, LibraryEntry, Run, Settings, SiteId } from "@grabberx/shared/lib/spec";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { parseJobSpec } from "@grabberx/shared/lib/spec-schema";
import { isOnePostRun, isPostLinkRun } from "@grabberx/shared/lib/shared-link";
import { isSinglesFolder } from "@grabberx/shared/lib/singles";
import { folderNameFor, siteForUrl } from "@grabberx/shared/lib/sites";
import { chosenContent, contentFor, storiesOf, takesPosts, updateContent } from "@grabberx/shared/lib/stories";
import { mediaChoiceOf, withLimitOf, withTake } from "@grabberx/shared/lib/update-take";
import type { UpdateTake } from "@grabberx/shared/lib/update-take";
import { isWholeAccountRun } from "@grabberx/shared/lib/whole-run";
import { cutoffOf, cutoffSetting, cutoffSiteOf } from "@grabberx/shared/lib/twitter-id";
import type { ArchiveTip } from "@grabberx/shared/lib/twitter-id";
import { CAUGHT_UP_AFTER, isMistaken, runsOfSource, siteOfSource } from "@/lib/folder-source";
import type { FolderSource } from "@/lib/folder-source";
import { compareRunIds } from "@/lib/run-order";
import { stopPoint } from "@/lib/stop-point";
import type { StopPoint } from "@/lib/stop-point";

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

/**
 * Adds the latest run's time, site and state to a Library entry. Up to date means its latest real run covered
 * the whole account and finished without failures, and nothing is running.
 */
export function enrichLibraryEntry(
  entry: LibraryEntry,
  runs: readonly Run[],
  activeRuns: readonly Run[] = [],
  /** Whose folder it is, where the caller knows: a failure about another name is none of the account's. */
  source?: AccountSource,
): LibraryEntry {
  const key = folderKey(entry.folder);
  const hasActive = activeRuns.some((run) => isActiveStatus(run.status) && folderKey(folderNameFor(run.spec)) === key);
  const history = runsForFolder(entry.folder, runs).filter((run) => !isMistaken(run, source));
  // Runs from before the user said whose folder it is were about another account, so how they ended is no news of this one.
  const since = history.filter((run) => !(source?.at !== undefined && Date.parse(run.startedAt ?? "") <= source.at));
  const latest = history.find((run) => !run.spec.simulate);
  const latestAny = latest ?? history[0];
  // A single post's link says nothing about the account, so its site counts only when there is nothing else.
  const accountRuns = history.filter((run) => !isPostLinkRun(run.spec));
  const sited = accountRuns.find((run) => !run.spec.simulate) ?? accountRuns[0];
  const site = sited?.spec.site ?? (latestAny ? (siteForUrl(latestAny.spec.account)?.id ?? "url") : undefined);
  const lastRunAt = newerIso(entry.lastRunAt, latest?.endedAt ?? latest?.startedAt);
  // A download of stories alone says nothing about the account's posts, so those keep the state they had.
  const state = since.find((run) => !run.spec.simulate && takesPosts(run.spec)) ?? since.find((run) => !run.spec.simulate);
  const stories = since.find((run) => !run.spec.simulate && storiesOf(run.spec).length > 0);
  const health = (state && healthOf(state, isWholeAccountRun(state.spec))) ?? (stories && storyErrorOf(stories) === "auth" ? "storySignIn" : null);

  return {
    ...entry,
    ...(lastRunAt ? { lastRunAt } : {}),
    ...(site ? { site } : {}),
    ...(state ? { lastRunStatus: state.status } : {}),
    lastRunFailed: state !== undefined && (state.status === "failed" || state.counts.failed > 0),
    ...(health ? { health } : {}),
    upToDate: !hasActive && state?.status === "done" && state.counts.failed === 0 && isWholeAccountRun(state.spec),
  };
}

function newerIso(a: string | undefined, b: string | undefined): string | undefined {
  if (!a || !b) return a || b;
  const [ta, tb] = [Date.parse(a), Date.parse(b)];
  if (Number.isNaN(ta)) return b;
  if (Number.isNaN(tb)) return a;
  return tb >= ta ? b : a;
}

/** The folder of single files from many pages (ADR-44): there is no account in it to update. */
export const holdsSingles = (folder: string, from: FolderSource | undefined): boolean => isSinglesFolder(folder) && from?.source === undefined && from?.sites[0] === "url";

/** The user's own files, not linked to an account (ADR-45). */
export const holdsOwnFiles = (from: FolderSource | undefined): boolean => from?.own === true && from.source === undefined;

export const holdsNoAccount = (folder: string, from: FolderSource | undefined): boolean => holdsSingles(folder, from) || holdsOwnFiles(from);

/** Only links of single posts were downloaded into it, and the user didn't say whose folder it is. `runs`: the folder's. */
const holdsOnlyPosts = (runs: readonly Run[], from: FolderSource | undefined): boolean =>
  from?.source?.at === undefined && runs.length > 0 && runs.every((run) => isPostLinkRun(run.spec));

/** Its posts are some account's, and nothing says which: the user is asked once (`server/set-account.ts`). */
export const needsAccount = (folder: string, runs: readonly Run[], from: FolderSource | undefined): boolean =>
  from !== undefined && from.source?.account === undefined && !holdsNoAccount(folder, from) && !holdsOnlyPosts(runs, from);

/**
 * A Library "Update": the latest run's preferences without its one-off parts (preview, --range, dates,
 * --no-skip), plus a cutoff so it fetches only new posts, and stories as the setting says.
 */
export function buildUpdateSpec(
  folder: string,
  entry: LibraryEntry,
  runs: readonly Run[],
  settings: Settings,
  options: UpdateOptions = {},
): ActionResult<UpdatePlan> {
  const found = updateBase(folder, entry, runs, settings, options.from);
  if (!found.ok) return found;
  const { base, take, usual, assumedSite, all } = found.data;
  if (take.content.length === 0) {
    return { ok: false, error: `Only stories are saved in ${folder}, and updates leave those out (Settings → Downloads → Stories in updates).` };
  }
  const { archiveTip, from } = options;
  const spec = withTake(base, take, usual);
  const plan = carriedOver(spec, spec.simulate ? { caughtUp: false } : stopPoint(spec, all, { archiveTip, gap: from?.gap }), assumedSite);
  return plan.ok && !options.unlimited ? { ok: true, data: { ...plan.data, spec: withLimitOf(plan.data.spec, from?.take) } } : plan;
}

/** What the folder's updates take now, and of which site. `usual` is what was chosen for it, without the setting for stories. Null when there is nothing to update. */
export function accountTake(folder: string, entry: LibraryEntry, runs: readonly Run[], settings: Settings, from: FolderSource | undefined): (UpdateTake & { site: SiteId; usual: UpdateTake }) | null {
  const found = updateBase(folder, entry, runs, settings, from);
  return found.ok ? { ...found.data.take, site: found.data.base.site, usual: found.data.usual } : null;
}

export interface UpdateOptions {
  /** The newest post IDs already stored in the folder's `archive.sqlite3`. */
  archiveTip?: ArchiveTip;
  /**
   * Whose folder it is (`settleFolderSources`). Every caller that can start or offer an update passes it: run history
   * alone can't tell.
   */
  from?: FolderSource;
  /** Without the limit set for the account: another one was asked for, or a run finds what it missed. */
  unlimited?: boolean;
}

interface UpdateBase {
  base: JobSpec;
  /** What the update takes. Nothing, where the setting leaves out all the account has. */
  take: UpdateTake;
  /** What was chosen for the account, where the setting for stories makes an update take more or less. */
  usual: UpdateTake;
  assumedSite?: SiteId;
  /** The folder's runs, newest first. */
  all: Run[];
}

function updateBase(
  folder: string,
  entry: LibraryEntry,
  runs: readonly Run[],
  settings: Settings,
  from: FolderSource | undefined,
): ActionResult<UpdateBase> {
  if (holdsSingles(folder, from)) return { ok: false, error: `${folder} holds single files from different pages, so there is nothing to update.` };
  if (holdsOwnFiles(from)) return { ok: false, error: `${folder} holds only your own files, so there is nothing to update.` };
  const all = runsForFolder(folder, runs);
  const history = runsOfSource(all.filter((run) => !isOnePostRun(run.spec)), from?.source);
  // Without this, a folder such as instagram_posts would be guessed to be an X account of that name.
  if (holdsOnlyPosts(all, from)) {
    return { ok: false, error: `Only single posts are saved in ${folder}, so there is nothing to update.` };
  }
  const realRuns = history.filter((run) => !run.spec.simulate);
  // A preview never downloads, but it is still the best record of where the account lives.
  const known = realRuns.length > 0 ? realRuns : history;
  const previous = known.find((run) => takesPosts(run.spec)) ?? known[0];

  if (!previous) {
    // Its files name the site or nothing does: taking a folder that says nothing for X's account of that name would put
    // someone else's posts in it.
    const source = from?.source;
    if (!source?.account) {
      return {
        ok: false,
        error: `grabberX doesn't know which site ${folder} came from. Choose Set account… in the album's menu in the Library.`,
      };
    }
    const onDisk: Layout = entry.layout === "unknown" ? { kind: "byType" } : { kind: entry.layout };
    const choice: Content[] = from?.stories ? ["stories", "posts"] : ["posts"];
    const own: JobSpec = { ...createDefaultSpec(settings), site: source.site, account: source.account, ...(source.id ? { accountId: source.id } : {}), layout: onDisk };
    const base = folderKey(folderNameFor(own)) === folderKey(folder) ? own : { ...own, folder };
    const assumed = from?.guessed ? siteOfSource(source) : undefined;
    return { ok: true, data: { base, ...takesOf(source.site, { content: choice, media: base.media }, settings, from), assumedSite: assumed, all } };
  }

  const base = ofSource(previous.spec, from?.source, folder);
  const chosen = { content: chosenContent(known.map((run) => run.spec)), media: mediaChoiceOf(previous.spec) };
  return { ok: true, data: { base, ...takesOf(base.site, chosen, settings, from), all } };
}

/** What was set for the account in the app stands above the setting for stories, which is for the accounts without it. */
function takesOf(site: SiteId, chosen: UpdateTake, settings: Settings, from: FolderSource | undefined): Pick<UpdateBase, "take" | "usual"> {
  if (from?.take) {
    const take = { content: contentFor(site, from.take.content), media: from.take.media, ...(from.take.limit ? { limit: from.take.limit } : {}) };
    return { take, usual: take };
  }
  return { take: { ...chosen, content: updateContent(site, chosen.content, settings.storyUpdates) }, usual: chosen };
}

/** A run's settings for the account as it is known now: its username may have changed since, and its number been seen. */
function ofSource(spec: JobSpec, source: AccountSource | undefined, folder: string): JobSpec {
  if (source?.account === undefined || (source.account === spec.account && source.id === spec.accountId)) return spec;
  const { accountId: _old, ...rest } = spec;
  const own: JobSpec = { ...rest, site: source.site, account: source.account, ...(source.id ? { accountId: source.id } : {}) };
  return folderKey(folderNameFor(own)) === folderKey(folder) ? own : { ...own, folder };
}

function carriedOver(
  base: JobSpec,
  stop: StopPoint,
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

/**
 * The spec "Run again" queues: the recorded one, with the points an incremental run stops at read again. `freshCutoff`
 * true makes any run incremental, and false keeps the recorded points.
 */
export function runAgainSpec(
  { spec }: Run,
  runs: readonly Run[],
  { freshCutoff, ...known }: { archiveTip?: ArchiveTip; gap?: HistoryGap; freshCutoff?: boolean } = {},
): JobSpec {
  const isIncremental = cutoffOf(spec) !== undefined || spec.advanced.abortAfterSkipped !== undefined;
  if (spec.simulate || spec.postId || freshCutoff === false || !(freshCutoff || isIncremental)) return spec;
  const { caughtUp, cutoff } = stopPoint(spec, runs, known);
  const { sincePostId: _id, sinceTime: _time, abortAfterSkipped, ...advanced } = spec.advanced;
  return {
    ...spec,
    advanced: {
      ...advanced,
      ...(caughtUp && abortAfterSkipped !== undefined ? { abortAfterSkipped } : {}),
      ...(cutoffSiteOf(spec) !== null && cutoff ? cutoffSetting(spec, cutoff) : {}),
    },
  };
}

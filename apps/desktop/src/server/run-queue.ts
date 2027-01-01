import "server-only";
import { mkdir, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { accountInLine, canAskById, identityStep, learnAccount, stepById } from "@grabberx/shared/lib/account-id";
import { captionStep } from "@grabberx/shared/lib/caption-step";
import { browsedStep, buildCommand, isTikTokStep, pageStep, stepTargetDirs, tiktokStep, withoutHold, WORKER_PARTS_DIR } from "@grabberx/shared/lib/command";
import { postIdOf, ProgressTracker, totalEligible } from "@grabberx/shared/lib/progress";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { mayBeSingle } from "@grabberx/shared/lib/singles";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import type { AccountProblem, ErrorKind, JobSpec, Run, RunEvent, RunStatus, Settings, Step, StreamEvent } from "@grabberx/shared/lib/spec";
import { isListEnd, newestListedIn } from "@grabberx/shared/lib/post-info";
import { cutoffSiteOf, minPostId, tipForSpec } from "@grabberx/shared/lib/twitter-id";
import { accountProblemOf, coversWholeAccount, isAccountGoneLine, worseProblem } from "@/lib/account-gone";
import { isStory, takesPosts } from "@grabberx/shared/lib/stories";
import { pickErrorKind } from "@grabberx/shared/lib/error-kind";
import { clockTime, siteKey, siteName } from "@grabberx/shared/lib/request-site";
import { classifyError, isFailedTry, needsBrowser } from "@grabberx/shared/lib/parse-line";
import { browserLabel } from "@/lib/cookie-check";
import { compareRunIds } from "@/lib/run-order";
import { captionNotesDir, markWhole, takeCaptionNotes } from "@/server/caption-index";
import { readArchiveTip as defaultReadArchiveTip } from "@/server/archive";
import { browser as defaultBrowser } from "@/server/browse-page";
import type { BrowsedPage } from "@/server/browse-page";
import { freeGB as defaultFreeGB } from "@/server/disk-space";
import { FolderBusyError, isFolderMoving } from "@/server/folder-claims";
import { commandSettings as defaultCommandSettings } from "@/server/gallery-dl";
import { askPerson } from "@/server/own-browser";
import type { AskPerson } from "@/server/own-browser";
import { findPageReader } from "@/server/page-reader";
import { PartWatcher, partKey } from "@/server/part-watch";
import { resolveAccountDir } from "@/server/paths";
import { phoneIsUsing } from "@/server/phone-hold";
import { serial } from "@/server/pool";
import { FIRST_PAGE, POSTS_PER_PAGE, requestBudget } from "@/server/request-budget";
import type { RequestBudget } from "@/server/request-budget";
import { startProcess, sweepPartFiles } from "@/server/runner";
import type { ProcessHandle, ProcessResult, StartProcess } from "@/server/runner";
import { globalSingleton } from "@/server/singleton";
import {
  appendLog,
  claimQueueLock,
  discardRunRecord,
  getRun,
  getSettings as loadSettings,
  isValidRunId,
  listRuns,
  pruneRuns,
  saveCachedTotal as defaultSaveCachedTotal,
  saveRun,
  setAccountPaused,
} from "@/server/store";
import { probeTotal as defaultProbeTotal, totalCacheKey } from "@/server/total-probe";
import type { ProbeOptions, ProbeTotal } from "@/server/total-probe";
import { enqueuedRuns } from "@/server/run-signal";
import { dropCheckResult } from "@/server/update-check-store";
import { folderChanged } from "@/server/warm-signal";
import { startWorkers, WORKER_STAGGER_MS } from "@/server/workers";

const BUFFERED_EVENTS = 500;
const LOG_FLUSH_MS = 250;
const LOG_FLUSH_BYTES = 64 * 1024;
const FINISHED_KEPT = 50;
const PROGRESS_TICK_MS = 1000;
/** Every this many ticks a download checks that the disk still has room. */
const SPACE_CHECK_TICKS = 15;
/** How soon a queue held for disk space looks again. */
const SPACE_RETRY_MS = 60_000;
/** How soon a queue held for a phone's own download looks again. The phone also says when it is done. */
const PHONE_RETRY_MS = 20_000;

export function isTerminalStatus(status: RunStatus): boolean {
  return status === "done" || status === "failed" || status === "stopped" || status === "interrupted";
}

function normalizeFolder(folder: string): string {
  return process.platform === "win32" ? folder.toLowerCase() : folder;
}

const folderOf = (run: Run) => normalizeFolder(folderNameFor(run.spec));

/**
 * Scheduling rule. Deliberately a separate pure function: the exact policy is expected to change
 * once "Update all" lands, and a table test is cheaper than a queue test.
 */
export function canStart(next: Run, running: Run[], limit: number): boolean {
  // Previews (spec.simulate) wait like downloads: --simulate still opens the account's archive.sqlite3.
  return running.length < limit && !running.some((run) => folderOf(run) === folderOf(next));
}

/** A download of a whole account from its newest post to its first, with nothing left out. */
function readsEveryPost(spec: JobSpec): boolean {
  const { range, abortAfterSkipped, sincePostId, sinceTime, filesizeMin, filesizeMax } = spec.advanced;
  const part = spec.dateFrom || spec.dateTo || range || abortAfterSkipped || sincePostId || sinceTime || filesizeMin || filesizeMax;
  return coversWholeAccount(spec) && takesPosts(spec) && spec.media === "all" && !part;
}

/** Local time as `2026-01-31T23-59-59`, which is safe in a file name. */
function timeStamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day}T${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

const cloneRun = (run: Run): Run => structuredClone(run);

interface QueueDeps {
  getSettings?: () => Promise<Settings>;
  startProcess?: StartProcess;
  commandSettings?: typeof defaultCommandSettings;
  probeTotal?: ProbeTotal;
  readArchiveTip?: typeof defaultReadArchiveTip;
  saveCachedTotal?: typeof defaultSaveCachedTotal;
  pauseAccount?: (folder: string) => Promise<unknown>;
  settleSingle?: (run: Run) => Promise<string | null>;
  dropEmptied?: (folder: string) => Promise<void>;
  budget?: Pick<RequestBudget, "spend" | "limited" | "heldUntil">;
  freeGB?: (dir: string) => Promise<number | null>;
  pageReader?: typeof findPageReader;
  browser?: typeof defaultBrowser;
  askPerson?: AskPerson;
  /** How far apart parallel workers start. */
  staggerMs?: number;
  /** How often a run's progress is read. */
  tickMs?: number;
}

/** What a subscriber that joins late is told, plus the run's place in line and its record writes. */
interface Feed {
  order?: number;
  events: RunEvent[];
  counts?: RunEvent;
  progress?: RunEvent;
  status?: RunEvent;
  write: ReturnType<typeof serial>;
}

interface ActiveRun {
  run: Run;
  stopRequested: boolean;
  handle?: ProcessHandle;
  finished: Promise<void>;
  tracker: ProgressTracker;
  settings: Settings;
  /** File-size lookups still in flight, so the closing numbers wait for them. */
  pendingStats: Set<Promise<void>>;
  /** Follows the current step's unfinished files; read once per tick for the speed. */
  parts?: PartWatcher;
  partPoll?: Promise<void>;
  progressTimer?: NodeJS.Timeout;
  probeAbort?: AbortController;
  /** Set once the run passed its count and asked for a fresh one, so it asks at most once. */
  totalRefreshed?: boolean;
  /** Kinds seen so far, not the lines: a verbose run can log error lines without end. */
  errorKinds: Set<ErrorKind>;
  /** Set while stories are read in a run that takes the posts too: what goes wrong there is kept apart (`Run.storyError`). */
  storyErrors?: Set<ErrorKind>;
  /** What tries at a file ran into. It counts once the file itself fails: until then another address may have it. */
  triedInVain: Set<ErrorKind>;
  /** The disk ran low, so the run was ended before it filled it. */
  lowSpace?: boolean;
  ticks: number;
  /** Files seen since the last page of posts was counted. */
  sincePage: number;
  /** gallery-dl doesn't know the site; "read" once its page is read instead. */
  unsupported?: "found" | "read";
  /** The line that asked for a browser window; "used" once one has read the page, or couldn't. */
  wantsBrowser?: string;
  browsed?: BrowsedPage | "used";
  /** The username wasn't found, or is someone else's now, so the account is asked for by its number. */
  byId?: true;
  /** What came of opening the site's check in the person's own browser. */
  askedPerson?: Awaited<ReturnType<AskPerson>>;
  /** A line said the account is deleted, suspended or taken down. */
  gone?: boolean;
  /** What a warning or error line said about the account itself. */
  problem?: AccountProblem;
  /** The newest post TikTok listed. Of several lists the oldest such: a post that came out between two may be in one only. */
  newestListed?: string;
  /** How many processes of the current step looked at every post they had to. */
  listsEnded: number;
  logBuffer: string[];
  logBytes: number;
  logWrite: ReturnType<typeof serial>;
  logTimer?: NodeJS.Timeout;
}

export class RunQueue {
  private readonly deps: Required<QueueDeps>;
  private readonly ready: Promise<void>;
  private readonly runs = new Map<string, Run>();
  private readonly feeds = new Map<string, Feed>();
  /** Ids claimed by an enqueue that has not finished saving yet; see `allocateRunId`. */
  private readonly reserved = new Set<string>();
  private requestCount = 0;
  private readonly active = new Map<string, ActiveRun>();
  /** Runs whose download has ended while their file may still move to another folder: theirs is not free yet. */
  private readonly ending = new Set<Run>();
  private readonly listeners = new Map<string, Set<(event: StreamEvent) => void>>();
  private readonly finished: string[] = [];
  /** So two enqueues in the same tick cannot both claim the same id. */
  private readonly idLock = serial();
  private pumping = false;
  private closing = false;
  private pumpAgain = false;
  /** Why a queued run is not starting although there is room for it, in a few words for the task list. */
  private readonly holds = new Map<string, string>();
  private wakeTimer?: NodeJS.Timeout;

  constructor(deps: QueueDeps = {}) {
    this.deps = {
      getSettings: deps.getSettings ?? loadSettings,
      startProcess: deps.startProcess ?? startProcess,
      commandSettings: deps.commandSettings ?? defaultCommandSettings,
      probeTotal: deps.probeTotal ?? defaultProbeTotal,
      readArchiveTip: deps.readArchiveTip ?? defaultReadArchiveTip,
      saveCachedTotal: deps.saveCachedTotal ?? defaultSaveCachedTotal,
      pauseAccount: deps.pauseAccount ?? ((folder) => setAccountPaused(folder, true)),
      // Loaded when needed: it looks at this queue itself.
      settleSingle: deps.settleSingle ?? (async (run) => (await import("@/server/singles")).settleSingle(run)),
      dropEmptied: deps.dropEmptied ?? (async (folder) => (await import("@/server/singles")).dropEmptied(folder)),
      budget: deps.budget ?? requestBudget,
      freeGB: deps.freeGB ?? defaultFreeGB,
      pageReader: deps.pageReader ?? findPageReader,
      browser: deps.browser ?? defaultBrowser,
      askPerson: deps.askPerson ?? askPerson,
      staggerMs: deps.staggerMs ?? WORKER_STAGGER_MS,
      tickMs: deps.tickMs ?? PROGRESS_TICK_MS,
    };
    this.ready = this.markInterrupted().then(
      () => undefined,
      (error: unknown) => console.error("grabberX: could not clean up interrupted runs.", error),
    );
  }

  whenReady(): Promise<void> {
    return this.ready;
  }

  /**
   * Throws `FolderBusyError` when the run's folder is being moved or deleted. Every caller comes through here (the
   * scheduler, Retry failed, Run again, the phone, the new-download form), so the check is here and not in each.
   */
  async enqueue(spec: JobSpec, options: { scheduled?: boolean; remote?: boolean } = {}): Promise<Run> {
    const folder = folderNameFor(spec);
    if (isFolderMoving(folder)) throw new FolderBusyError(folder);
    await this.ready;
    const settings = await this.deps.getSettings();
    const { steps, id } = await this.idLock(async () => ({
      steps: buildCommand(spec, await this.deps.commandSettings(settings)),
      id: await this.allocateRunId(folderNameFor(spec)),
    }));
    const order = (this.requestCount += 1);
    const run: Run = {
      id,
      spec,
      steps,
      status: "queued",
      stepIndex: 0,
      counts: { saved: 0, skipped: 0, failed: 0 },
      ...(options.scheduled ? { scheduled: true } : {}),
      ...(options.remote ? { remote: true } : {}),
    };
    // Persist before registering. A record that fails to save must leave nothing in memory, or a
    // later pump starts a download the user was told could not start.
    try {
      await saveRun(run);
    } finally {
      // Once the record is on disk, `runs` guards the id and the reservation is no longer needed.
      this.reserved.delete(id);
    }
    // Checked again with nothing awaited before the run is registered: a move or a delete claims its folder and
    // then looks for runs, so a run is either seen by that look or sees the claim here.
    if (isFolderMoving(folder)) {
      await discardRunRecord(id).catch(() => {});
      throw new FolderBusyError(folder);
    }
    this.runs.set(id, run);
    const feed = this.feedOf(id);
    feed.order = order;
    feed.status = { t: "status", status: "queued", stepIndex: 0 };
    if (!spec.simulate) dropCheckResult(folderNameFor(spec));
    enqueuedRuns.emit("enqueued", cloneRun(run));
    await this.pump();
    return cloneRun(run);
  }

  async stop(id: string): Promise<boolean> {
    await this.ready;
    if (!isValidRunId(id)) return false;
    const run = this.runs.get(id) ?? (await getRun(id));
    if (!run) return false;

    if (run.status === "queued") {
      this.holds.delete(id);
      run.endedAt = new Date().toISOString();
      await this.setStatus(run, "stopped");
      this.rememberFinished(id);
      return true;
    }

    const active = this.active.get(id);
    if (!active) return false;
    active.stopRequested = true;
    if (run.status !== "stopping") await this.setStatus(run, "stopping");
    await active.handle?.stop();
    await active.finished;
    return true;
  }

  private async stopEach(ids: string[]): Promise<number> {
    return (await Promise.all(ids.map((id) => this.stop(id)))).filter(Boolean).length;
  }

  /** Cancels every run currently waiting in the queue, leaving running downloads alone. */
  async clearQueued(): Promise<number> {
    await this.ready;
    return this.stopEach(this.queuedInOrder().map((run) => run.id));
  }

  /** Stops all queued runs first (so nothing new starts) and then stops every running download. */
  async stopAll(): Promise<number> {
    await this.ready;
    return (await this.clearQueued()) + (await this.stopEach([...this.active.keys()]));
  }

  /**
   * Stops every active run (taskkill on the tree, then the `.part` sweep) and starts nothing new, for when
   * the app is quitting. Runs still queued keep their record and are cleaned up on the next start.
   */
  async shutdown(): Promise<void> {
    await this.ready;
    this.closing = true;
    clearTimeout(this.wakeTimer);
    await this.stopEach([...this.active.keys()]);
  }

  get(id: string): Run | undefined {
    const run = this.runs.get(id);
    return run ? cloneRun(run) : undefined;
  }

  private activeRuns(): Run[] {
    return [...this.runs.values()].filter((run) => isActiveStatus(run.status));
  }

  list(): Run[] {
    return this.activeRuns().map(cloneRun);
  }

  findActive(folder: string): Run | undefined {
    const wanted = normalizeFolder(folder);
    const found = this.activeRuns().find((run) => folderOf(run) === wanted);
    return found && cloneRun(found);
  }

  queuePosition(id: string): number {
    return this.queuedInOrder().findIndex((run) => run.id === id) + 1;
  }

  /**
   * First asked, first started. A run joins `runs` only after its record is saved, so overlapping
   * enqueues can register in a different order than they were requested; the sequence number keeps
   * the order of the requests (run ids cannot: two folders in one second sort by name).
   */
  private queuedInOrder(): Run[] {
    return [...this.runs.values()]
      .filter((run) => run.status === "queued")
      .sort((a, b) => {
        const left = this.feeds.get(a.id)?.order;
        const right = this.feeds.get(b.id)?.order;
        // No request number (not queued through enqueue): fall back to the id, oldest first.
        return left !== undefined && right !== undefined ? left - right : compareRunIds(b.id, a.id);
      });
  }

  /** Starts queued runs that can run now, e.g. after the concurrency limit was raised in Settings. */
  async resume(): Promise<void> {
    await this.ready;
    await this.pump();
  }

  subscribe(id: string, listener: (event: StreamEvent) => void): () => void {
    let set = this.listeners.get(id);
    if (!set) this.listeners.set(id, (set = new Set()));
    set.add(listener);
    return () => {
      const current = this.listeners.get(id);
      current?.delete(listener);
      if (current?.size === 0) this.listeners.delete(id);
    };
  }

  snapshot(id: string): { run: Run; events: RunEvent[] } | undefined {
    const run = this.runs.get(id);
    if (!run) return undefined;
    const feed = this.feeds.get(id);
    const status = feed?.status ?? ({ t: "status", status: run.status, stepIndex: run.stepIndex } satisfies RunEvent);
    const events = [...(feed?.events ?? []), feed?.counts, feed?.progress, status].filter((event) => event !== undefined);
    return { run: cloneRun(run), events };
  }

  /**
   * Resolves with the run once it reaches a terminal status. The scheduler uses it to know when a
   * whole pass has finished, without polling. An unknown or already finished run resolves at once.
   */
  waitFor(id: string): Promise<Run | undefined> {
    const found = this.runs.get(id);
    if (!found || isTerminalStatus(found.status)) return Promise.resolve(this.get(id));
    return new Promise((resolve) => {
      const settle = (): void => {
        const run = this.runs.get(id);
        if (run && !isTerminalStatus(run.status)) return;
        unsubscribe();
        resolve(this.get(id));
      };
      const unsubscribe = this.subscribe(id, settle);
      // The status can change between the read above and the subscription.
      settle();
    });
  }

  private feedOf(id: string): Feed {
    let feed = this.feeds.get(id);
    if (!feed) this.feeds.set(id, (feed = { events: [], write: serial() }));
    return feed;
  }

  private async allocateRunId(folder: string): Promise<string> {
    const base = `${timeStamp(new Date())}_${folder}`;
    let id = base;
    // `reserved` covers the window where an enqueue has claimed an id but has not saved (and so has
    // not registered) it yet. Without it, two enqueues in one second would pick the same id.
    for (let attempt = 2; this.runs.has(id) || this.reserved.has(id) || (await getRun(id)) !== undefined; attempt++) {
      id = `${base}-${attempt}`;
    }
    this.reserved.add(id);
    return id;
  }

  private async pump(): Promise<void> {
    if (this.closing) return;
    if (this.pumping) {
      this.pumpAgain = true;
      return;
    }
    this.pumping = true;
    try {
      do {
        this.pumpAgain = false;
        let settings: Settings;
        try {
          settings = await this.deps.getSettings();
        } catch (error) {
          console.error("grabberX: could not read settings, so queued runs stay queued.", error);
          return;
        }
        const passedOver = new Set<string>();
        for (const run of this.queuedInOrder()) {
          // The list is a snapshot, and beginRun awaits: a queued run can be stopped, and a running
          // one can end, meanwhile. Both are read fresh for every candidate.
          if (run.status !== "queued") continue;
          const running = [...[...this.active.values()].map((entry) => entry.run), ...this.ending];
          // A folder can become free while another run starts: the one that waits for it longest goes first.
          if (passedOver.has(folderOf(run))) continue;
          if (!canStart(run, running, settings.concurrency) || (await this.held(run, settings))) {
            passedOver.add(folderOf(run));
            continue;
          }
          if (run.status !== "queued") continue;
          await this.beginRun(run, settings);
          // Starting it took a moment, in which one passed over may have got its turn.
          if (run.status !== "queued") {
            this.pumpAgain = true;
            break;
          }
        }
      } while (this.pumpAgain);
    } finally {
      this.pumping = false;
    }
  }

  /**
   * Whether a run that could start has to wait: for room on the disk, or, when the schedule started it, for a site
   * that has had its share of requests. A download the user asked for is never held back for a site.
   */
  private async held(run: Run, settings: Settings): Promise<boolean> {
    this.holds.delete(run.id);
    const site = siteKey(run.spec);
    const until = run.scheduled ? await this.deps.budget.heldUntil(site) : null;
    if (until !== null) {
      this.holds.set(run.id, `Waiting for ${siteName(site)} until ${clockTime(until)}`);
      this.wakeIn(until - Date.now());
      return true;
    }
    // Not even a download the user asked for: the phone and the PC would use up one limit together.
    if (phoneIsUsing(site)) {
      this.holds.set(run.id, `Your phone is downloading from ${siteName(site)}`);
      this.wakeIn(PHONE_RETRY_MS);
      return true;
    }
    if (run.spec.simulate || !(await this.isLow(settings))) return false;
    this.holds.set(run.id, "Waiting for disk space");
    this.wakeIn(SPACE_RETRY_MS);
    return true;
  }

  private async isLow(settings: Settings): Promise<boolean> {
    if (settings.minFreeGB <= 0) return false;
    const free = await this.deps.freeGB(settings.mediaRoot);
    return free !== null && free < settings.minFreeGB;
  }

  /** Looks at the line again later. A second, sooner reason wins; a later one finds its own time at that look. */
  private wakeIn(ms: number): void {
    const at = Date.now() + Math.max(1000, ms);
    if (this.wakeTimer && this.wakeAt <= at) return;
    clearTimeout(this.wakeTimer);
    this.wakeAt = at;
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = undefined;
      void this.pump();
    }, at - Date.now());
    this.wakeTimer.unref?.();
  }

  private wakeAt = 0;

  /** Why a queued run waits, when it is not just for its turn. */
  holdOf(id: string): string | undefined {
    return this.runs.get(id)?.status === "queued" ? this.holds.get(id) : undefined;
  }

  private async beginRun(run: Run, settings: Settings): Promise<void> {
    // spawn() reports a missing working directory as ENOENT, which would read as "gallery-dl not found".
    await mkdir(settings.mediaRoot, { recursive: true }).catch(() => {});
    // A Stop can land during that await. It has already marked the run stopped and told the user so,
    // so the run must not start after all.
    if (run.status !== "queued") return;
    // A phone may have been given the site during it, too. The run starts when the phone is done.
    if (phoneIsUsing(siteKey(run.spec))) return this.wakeIn(PHONE_RETRY_MS);
    run.status = "running";
    run.startedAt = new Date().toISOString();
    run.stepIndex = 0;
    let openGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const active: ActiveRun = {
      run,
      stopRequested: false,
      finished: Promise.resolve(),
      tracker: new ProgressTracker(Date.now()),
      settings,
      pendingStats: new Set(),
      errorKinds: new Set(),
      triedInVain: new Set(),
      logBuffer: [],
      logBytes: 0,
      logWrite: serial(),
      ticks: 0,
      sincePage: 0,
      listsEnded: 0,
    };
    // `finished` is a real promise before the first await: a Stop that lands during the status write
    // below must wait for the work, not resolve against a placeholder. The gate holds the run until
    // the "running" status is saved, and `execute` then sees any stop that arrived meanwhile.
    active.finished = gate.then(() =>
      this.execute(active).catch(async (error: unknown) => {
        console.error("grabberX: a run failed unexpectedly.", error);
        await this.finalize(active, "failed", "unknown");
      }),
    );
    this.active.set(run.id, active);
    active.progressTimer = setInterval(() => {
      this.pollParts(active);
      this.publishProgress(active);
      active.ticks += 1;
      if (active.ticks % SPACE_CHECK_TICKS === 0) void this.endIfLow(active);
    }, this.deps.tickMs);
    active.progressTimer.unref?.();
    this.startProbe(active);
    try {
      await this.setStatus(run, "running");
    } finally {
      openGate();
    }
  }

  /** Ends a download before it fills the disk: a full system disk breaks more than the download. */
  private async endIfLow(active: ActiveRun): Promise<void> {
    if (active.lowSpace || active.stopRequested || active.run.spec.simulate) return;
    if (!(await this.isLow(active.settings)) || active.stopRequested) return;
    active.lowSpace = true;
    this.log(active, `grabberX: less than ${active.settings.minFreeGB} GB is free, so the download was stopped.`);
    await active.handle?.stop();
  }

  private async execute(active: ActiveRun): Promise<void> {
    const { run, settings } = active;
    let postsFailed: ErrorKind | undefined;
    for (let index = 0; index < run.steps.length; index += 1) {
      // Checked before the write too: once Stop has set "stopping", writing "running" would undo it.
      if (active.stopRequested) break;
      if (index > 0) await this.setStatus(run, "running", index);
      // Stop can land while that status write is in flight. Recheck right before spawning, so no
      // process starts once a stop was requested.
      if (active.stopRequested) break;
      const step = run.steps[index]!;
      const failedBefore = run.counts.failed;
      active.storyErrors = isStory(step.label) && takesPosts(run.spec) ? new Set() : undefined;
      const read = identityStep(await this.ownReader(step, run.spec), run.spec);
      const own = settings.saveCaptions && !run.spec.simulate ? captionStep(read, captionNotesDir(), run.id) : read;
      active.listsEnded = 0;
      const handle = await this.startStep(active, own);
      active.handle = handle;
      // Creating a parallel step's folder awaits; a Stop that landed meanwhile found no handle to stop.
      if (active.stopRequested || active.lowSpace) await handle.stop();
      const result = await handle.done;
      active.handle = undefined;
      if (step.workers) await this.removeWorkerParts(run, settings);
      if (this.askById(active, result)) {
        index -= 1;
        continue;
      }
      if (active.storyErrors && !active.stopRequested && !active.lowSpace && !result.spawnError && (result.exitCode !== 0 || active.storyErrors.size > 0)) {
        run.storyError ??= pickErrorKind(active.storyErrors);
        // TikTok's stories: gallery-dl says what it couldn't read and ends as if all was well.
        this.say(active, result.exitCode === 0 ? `Some of the ${step.label} couldn't be read.` : `The ${step.label} couldn't be read. The download continues without them.`);
        continue;
      }
      if (result.exitCode !== null) run.exitCode = result.exitCode;
      if (active.stopRequested) break;
      if (isStory(step.label) && result.exitCode === 0 && run.counts.failed > failedBefore) run.storyError ??= pickErrorKind(active.errorKinds);
      if (active.unsupported === "found" && (await this.readPageInstead(active))) {
        index -= 1;
        continue;
      }
      if (active.wantsBrowser && !active.browsed && !active.lowSpace && ((await this.askPerson(active)) || (!active.browsed && (await this.readInBrowser(active, result.exitCode !== 0))))) {
        index -= 1;
        continue;
      }
      if (active.lowSpace) {
        await this.sweep(run, settings);
        await this.finalize(active, "failed", "diskFull");
        return;
      }
      if (result.spawnError || result.exitCode !== 0) {
        await this.sweep(run, settings);
        let errorKind: ErrorKind;
        if (result.spawnError) errorKind = result.spawnError === "ENOENT" ? "binaryMissing" : "unknown";
        else errorKind = (await this.pauseIfGone(active)) ? "notFound" : pickErrorKind(active.errorKinds);
        // Some posts only: they are noted down, and what comes after them has nothing to do with it.
        if (!run.spec.simulate && !isStory(step.label) && active.listsEnded >= (own.workers?.length ?? 1)) {
          postsFailed ??= errorKind;
          continue;
        }
        await this.finalize(active, "failed", errorKind);
        return;
      }
    }
    await this.sweep(run, settings);
    if (postsFailed && !active.stopRequested) {
      run.sawAll = true;
      await this.finalize(active, "failed", postsFailed);
    } else await this.finalize(active, active.stopRequested ? "stopped" : "done");
  }

  /** TikTok's posts and stories, read by grabberX's own reader where this install has it (ADR-47, ADR-51). */
  private async ownReader(step: Step, spec: JobSpec): Promise<Step> {
    if (!isTikTokStep(step)) return step;
    const reader = await this.deps.pageReader();
    return reader ? tiktokStep(step, spec, reader.extractors) : step;
  }

  /**
   * An account whose username the site doesn't know any more, or gave to someone else, has a new one. Its number still
   * finds it, and what is printed on the way says the new username (`noteAccount`). Once a run.
   */
  private askById(active: ActiveRun, result: ProcessResult): boolean {
    const { run } = active;
    if (active.byId || active.stopRequested || active.lowSpace || result.spawnError || result.exitCode === 0 || !canAskById(run.spec)) return false;
    if (run.counts.saved > 0 || run.counts.skipped > 0 || active.problem === "suspended") return false;
    const kinds = active.storyErrors ?? active.errorKinds;
    if (!kinds.has("notFound") && !kinds.has("otherAccount")) return false;
    active.byId = true;
    active.gone = undefined;
    active.problem = undefined;
    active.errorKinds.clear();
    active.triedInVain.clear();
    run.counts.failed = 0;
    this.emitCounts(run);
    run.steps = run.steps.map((step) => stepById(step, run.spec));
    this.say(active, `@${run.spec.account} isn't this account's username anymore, so it is asked for by its number.`);
    return true;
  }

  /** Keeps the account's number for later runs, and its new username. */
  private noteAccount(active: ActiveRun, line: string): void {
    const { run } = active;
    const found = accountInLine(line);
    if (!found) return;
    const { account } = run.spec;
    run.spec = learnAccount(run.spec, found, folderNameFor(run.spec));
    if (run.spec.account !== account) this.say(active, `The account is @${run.spec.account} now. Its album keeps its name.`);
  }

  /** Puts the page reader's commands in place of the ones gallery-dl refused. False when there is no page reader. */
  private async readPageInstead(active: ActiveRun): Promise<boolean> {
    const { run } = active;
    active.unsupported = "read";
    const reader = await this.deps.pageReader();
    if (!reader) {
      run.counts.failed += 1;
      active.errorKinds.add("unsupported");
      return false;
    }
    run.steps = run.steps.map((step) => pageStep(step, run.spec, { ...reader, browser: this.deps.browser() !== null }));
    this.say(active, "gallery-dl doesn't know this site, so its page is read instead.");
    // As in execute: "running" must not undo a Stop that landed meanwhile.
    if (!active.stopRequested) await this.setStatus(run, "running");
    return true;
  }

  /**
   * A site's check is for the person who pressed Download here: it opens in their own browser, and the step is taken again
   * once it is passed. False when nobody is here, or it was tried already.
   */
  private async askPerson(active: ActiveRun): Promise<boolean> {
    const { run } = active;
    if (active.askedPerson || run.scheduled || run.remote || !active.wantsBrowser?.includes("ChallengeError")) return false;
    const { cookies } = run.spec.advanced;
    const label = browserLabel(cookies.browser);
    if (cookies.browser !== "none") this.say(active, `The site checks for a real person. It opens in ${label}: pass the check there, and the download continues.`);
    const abort = new AbortController();
    const asking = this.deps.askPerson(run.spec.account, cookies, abort.signal);
    active.handle = { pid: undefined, done: asking.then((): ProcessResult => ({ exitCode: null })), stop: async () => abort.abort() };
    if (active.stopRequested) abort.abort();
    const answer = await asking;
    active.askedPerson = answer;
    active.handle = undefined;
    if (active.stopRequested) return true;
    if (answer === "none") return false;
    if (answer === "opened") {
      this.say(active, `When the check is passed in ${label}, press Run again.`);
      run.counts.failed += 1;
      active.errorKinds.add("browserCheck");
      active.browsed = "used";
      return false;
    }
    // Opening Firefox may have updated it, and a passed check counts for one version only.
    const firefox = (await this.deps.pageReader())?.firefox;
    const isName = /^extractor\.page\.user-agent=/;
    if (firefox) run.steps = run.steps.map((step) => ({ ...step, argv: step.argv.map((arg) => (isName.test(arg) ? `extractor.page.user-agent=${firefox.name}` : arg)) }));
    active.wantsBrowser = undefined;
    // As in execute: "running" must not undo a Stop that landed meanwhile.
    if (!active.stopRequested) await this.setStatus(run, "running");
    return true;
  }

  /**
   * Lets the shell's hidden browser window read the page, and takes the step again with what it saw. False when it saw
   * nothing more; `failed` then says whether the step had failed for the want of it.
   */
  private async readInBrowser(active: ActiveRun, failed: boolean): Promise<boolean> {
    const { run } = active;
    const line = active.wantsBrowser!;
    const browse = this.deps.browser();
    const abort = new AbortController();
    if (browse) this.say(active, "A hidden browser window looks at the page.");
    const reading = browse ? browse(run.spec.account, { signal: abort.signal }) : Promise.resolve("check" as const);
    const done = reading.then((): ProcessResult => ({ exitCode: null }));
    active.handle = { pid: undefined, done, stop: async () => abort.abort() };
    if (active.stopRequested) abort.abort();
    const page = await reading;
    active.handle = undefined;
    active.browsed = typeof page === "string" ? "used" : page;
    if (active.stopRequested) return true;
    if (typeof page !== "string") {
      run.steps = run.steps.map((step) => browsedStep(step, page.file));
      await this.setStatus(run, "running");
      return true;
    }
    // What the download itself found is saved already, so there is nothing to tell.
    if (!failed) return false;
    if (line.includes("A browser has to")) {
      this.say(active, "The browser window couldn't start this page's player, so its pictures are taken.");
      run.steps = run.steps.map(withoutHold);
      await this.setStatus(run, "running");
      return true;
    }
    const check = page === "check" && line.includes("ChallengeError");
    if (!check) this.say(active, "The browser window couldn't read the page.");
    else if (active.askedPerson === "passed") this.say(active, "The check was passed, but the site still refuses grabberX. Some sites do.");
    else if (active.askedPerson === "waited") this.say(active, "The check wasn't passed in time. Pass it in Firefox, then press Run again.");
    else if (active.askedPerson) this.say(active, "The site checks for a real person. Choose your browser at Settings → Cookies from, then press Run again.");
    else {
      const who = run.remote ? "a phone" : "the schedule";
      this.say(active, `The site checks for a real person. It wasn't opened, because ${who} started this download. Press Run again on this PC to pass the check.`);
    }
    run.counts.failed += 1;
    active.errorKinds.add(check ? "browserCheck" : (classifyError(line) ?? "unknown"));
    return false;
  }

  /** One gallery-dl process, or for a parallel step its workers as one handle, log lines tagged "[2/4]". */
  private async startStep(active: ActiveRun, step: Step): Promise<ProcessHandle> {
    const { settings } = active;
    const start = (argv: string[], tag?: string): ProcessHandle =>
      this.deps.startProcess({
        exe: settings.galleryDlPath,
        argv,
        cwd: settings.mediaRoot,
        onEvent: (event) => this.handleEvent(active, event),
        onRaw: (_stream, line) => this.log(active, tag ? `${tag} ${line}` : line),
      });
    const workers = step.workers;
    void this.deps.budget.spend(siteKey(active.run.spec), FIRST_PAGE * Math.max(1, workers?.length ?? 1));
    await this.watchPartsOf(active, step);
    if (!workers || workers.length < 2) return start(step.argv);
    // gallery-dl creates a missing folder in a way that fails if another worker created it a moment earlier.
    // A preview writes nothing, so it creates no folder either.
    if (!active.run.spec.simulate) {
      try {
        for (const dir of stepTargetDirs(active.run.spec, settings, step.label)) await mkdir(dir, { recursive: true });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.log(active, `grabberX: could not create the folder for parallel downloads (${reason}); downloading one file at a time.`);
        return start(step.argv);
      }
    }
    return startWorkers(workers.map((argv, index) => () => start(argv, `[${index + 1}/${workers.length}]`)), this.deps.staggerMs);
  }

  /** Each worker kept its unfinished files in its own folder; finished files were moved out, so this is empty or debris. */
  private async removeWorkerParts(run: Run, settings: Settings): Promise<void> {
    try {
      const dir = resolveAccountDir(settings.mediaRoot, folderNameFor(run.spec));
      await rm(join(dir, WORKER_PARTS_DIR), { recursive: true, force: true });
    } catch (error) {
      console.warn("grabberX: could not remove the parallel workers' unfinished files.", error);
    }
  }

  /** A line of grabberX's own, in the log on the disk and on the run's page. */
  private say(active: ActiveRun, text: string): void {
    const line = `[grabberX][info] ${text}`;
    this.log(active, line);
    this.handleEvent(active, { t: "log", level: "info", line });
  }

  /** Counts and status belong to the queue, not to the parser, so only the other events arrive here. */
  private handleEvent(active: ActiveRun, event: RunEvent): void {
    const { run } = active;
    let counted = false;
    if (event.t === "log" && event.level === "info") {
      this.noteAccount(active, event.line);
      active.newestListed = minPostId(active.newestListed, newestListedIn(event.line));
      if (isListEnd(event.line)) active.listsEnded += 1;
    }
    if (event.t === "wait" && event.reason === "rateLimit") void this.deps.budget.limited(siteKey(run.spec), event.seconds);
    if (event.t === "file" && ++active.sincePage >= POSTS_PER_PAGE) {
      active.sincePage = 0;
      void this.deps.budget.spend(siteKey(run.spec), 1);
    }
    if (active.storyErrors && event.t === "log") {
      if (event.level === "error") {
        const kind = classifyError(event.line);
        if (!isFailedTry(event.line)) for (const known of kind ? [kind] : active.triedInVain.size > 0 ? active.triedInVain : (["unknown"] as const)) active.storyErrors.add(known);
        else if (kind) active.triedInVain.add(kind);
      }
      this.publish(run.id, event);
      return;
    }
    if (event.t === "log" && event.level === "error" && active.unsupported !== "read" && classifyError(event.line) === "unsupported") {
      active.unsupported = "found";
      return;
    }
    if (event.t === "log" && active.unsupported === "read" && !active.browsed && needsBrowser(event.line) && (this.deps.browser() || event.line.includes("ChallengeError"))) {
      active.wantsBrowser ??= event.line;
      return;
    }
    // Instagram only warns that an account is private, and the run goes on to find nothing.
    if (event.t === "log" && event.level !== "info") {
      const problem = accountProblemOf(event.line, run.spec);
      if (problem) active.problem = worseProblem(active.problem, problem);
    }
    if (event.t === "file") {
      counted = true;
      active.triedInVain.clear();
      if (event.kind === "saved") {
        run.counts.saved += 1;
        this.recordSavedFile(active, event.path);
      } else {
        run.counts.skipped += 1;
        active.tracker.recordSkip(Date.now(), postIdOf(event.path));
      }
    } else if (event.t === "log" && event.level === "error" && isFailedTry(event.line)) {
      const kind = classifyError(event.line);
      if (kind) active.triedInVain.add(kind);
    } else if (event.t === "log" && event.level === "error") {
      counted = true;
      run.counts.failed += 1;
      const kind = classifyError(event.line);
      for (const known of kind ? [kind] : active.triedInVain) active.errorKinds.add(known);
      if (isAccountGoneLine(event.line, run.spec)) active.gone = true;
    } else if (event.t !== "log" && event.t !== "wait") {
      return;
    }
    this.publish(run.id, event);
    if (counted) this.emitCounts(run);
  }

  private publish(id: string, event: RunEvent): void {
    const { events } = this.feedOf(id);
    events.push(event);
    if (events.length > BUFFERED_EVENTS) events.splice(0, events.length - BUFFERED_EVENTS);
    this.emit(id, event);
  }

  /** The size comes from the file itself: gallery-dl prints only the path. A file that cannot be read counts as 0 bytes. */
  private recordSavedFile(active: ActiveRun, path: string): void {
    const post = postIdOf(path);
    if (active.run.spec.simulate) {
      active.tracker.record(Date.now(), 0, { post });
      return;
    }
    const full = resolve(active.settings.mediaRoot, path);
    const key = partKey(full);
    // A date layout only reveals its folders as files land in them.
    void active.parts?.watch(dirname(full));
    const lookup: Promise<void> = stat(full)
      .then((info) => info.size, () => 0)
      .then((size) => active.tracker.record(Date.now(), size, { key, post }))
      .finally(() => void active.pendingStats.delete(lookup));
    active.pendingStats.add(lookup);
  }

  /**
   * Where this step's `.part` files appear: each parallel worker's own folder, or beside the final files. A
   * fixed layout names that folder up front; other layouts add theirs as files are saved. Awaited before the
   * step starts, so `.part` files left by an earlier run are seeded, not counted as this run's download.
   */
  private async watchPartsOf(active: ActiveRun, step: Step): Promise<void> {
    await this.stopWatchingParts(active);
    const { run, settings, tracker } = active;
    const { spec } = run;
    if (spec.simulate) return;
    const parts = new PartWatcher({
      seed: (key, size) => tracker.seedPart(key, size),
      grow: (key, size) => tracker.recordPart(Date.now(), key, size),
    });
    active.parts = parts;
    const dirs: string[] = [];
    if (step.workers && step.workers.length >= 2) {
      try {
        const partsRoot = join(resolveAccountDir(settings.mediaRoot, folderNameFor(spec)), WORKER_PARTS_DIR);
        step.workers.forEach((_, index) => dirs.push(join(partsRoot, `w${index + 1}`)));
      } catch {
        /* an invalid folder name never gets this far; without it there is just no live speed */
      }
    }
    if (spec.layout.kind === "byType" || spec.layout.kind === "flat") {
      dirs.push(...stepTargetDirs(spec, settings, step.label).map((dir) => resolve(settings.mediaRoot, dir)));
    }
    await Promise.all(dirs.map((dir) => parts.watch(dir)));
  }

  /** One reading at a time: a slow disk must not pile up overlapping reads. */
  private pollParts(active: ActiveRun): void {
    if (active.partPoll || !active.parts) return;
    active.partPoll = active.parts
      .poll()
      .catch(() => {})
      .finally(() => {
        active.partPoll = undefined;
      });
  }

  /** Lets a reading already under way land before anything closes the numbers. */
  private async stopWatchingParts(active: ActiveRun): Promise<void> {
    active.parts?.close();
    active.parts = undefined;
    await active.partPoll;
  }

  /**
   * The account media count is read in the background: a slow or failed lookup never delays the download,
   * it only means no progress bar.
   */
  private startProbe(active: ActiveRun, options: ProbeOptions = {}): void {
    const abort = new AbortController();
    active.probeAbort = abort;
    void this.deps
      .probeTotal(active.run.spec, active.settings, abort.signal, options)
      .then((total) => {
        if (total === undefined || abort.signal.aborted || !this.active.has(active.run.id)) return;
        active.tracker.setTotal(total);
        this.publishProgress(active);
      })
      .catch(() => {});
  }

  private publishProgress(active: ActiveRun, final = false, completed = false): void {
    const { run } = active;
    const now = Date.now();
    const progress = final ? active.tracker.finish(now, { completed }) : active.tracker.snapshot(now);
    // More posts than the count means the count is old (cached before the account grew); the bar would sit at 99%.
    if (!final && progress.total !== undefined && (progress.processed ?? 0) > progress.total && !active.totalRefreshed) {
      active.totalRefreshed = true;
      this.startProbe(active, { refresh: true });
    }
    run.progress = progress;
    const event: RunEvent = { t: "progress", progress };
    this.feedOf(run.id).progress = event;
    this.emit(run.id, event);
  }

  /** Lines are written in batches. One timer at a time, so lines that arrive after the run ended still land. */
  private log(active: ActiveRun, line: string): void {
    const chunk = `${line}\n`;
    active.logBuffer.push(chunk);
    active.logBytes += chunk.length;
    if (active.logBytes >= LOG_FLUSH_BYTES) void this.flushLog(active);
    else active.logTimer ??= setTimeout(() => void this.flushLog(active), LOG_FLUSH_MS);
  }

  private flushLog(active: ActiveRun): Promise<void> {
    clearTimeout(active.logTimer);
    active.logTimer = undefined;
    const chunk = active.logBuffer.join("");
    active.logBuffer = [];
    active.logBytes = 0;
    return active.logWrite(() =>
      appendLog(active.run.id, chunk).catch((error: unknown) => console.error("grabberX: could not write the run log.", error)),
    );
  }

  private emit(id: string, event: StreamEvent): void {
    for (const listener of [...(this.listeners.get(id) ?? [])]) {
      try {
        listener(event);
      } catch (error) {
        console.error("grabberX: an event listener failed.", error);
      }
    }
  }

  private emitCounts(run: Run): void {
    const event: RunEvent = { t: "counts", ...run.counts };
    this.feedOf(run.id).counts = event;
    this.emit(run.id, event);
  }

  /**
   * Status writes are chained per run. `saveRun` is a file write, and two overlapping writes could
   * land in the opposite order, leaving a stale status on disk (History would then show a run as
   * running long after it ended). Chaining also keeps the status events in order.
   */
  private setStatus(run: Run, status: RunStatus, stepIndex: number = run.stepIndex): Promise<void> {
    run.status = status;
    run.stepIndex = stepIndex;
    const event: RunEvent = { t: "status", status, stepIndex };
    const feed = this.feedOf(run.id);
    feed.status = event;
    return feed.write(async () => {
      await saveRun(run).catch((error: unknown) => console.error("grabberX: could not save the run record.", error));
      this.emit(run.id, event);
    });
  }

  private async finalize(active: ActiveRun, status: RunStatus, errorKind?: ErrorKind): Promise<void> {
    const { run, settings } = active;
    if (!this.active.has(run.id)) return;
    this.active.delete(run.id);
    this.ending.add(run);
    try {
      await this.close(active, status, errorKind);
    } finally {
      this.ending.delete(run);
    }
    await this.pump();
    void pruneRuns(settings.historyRetention).catch((error: unknown) => {
      console.error("grabberX: could not prune run history.", error);
    });
  }

  private async close(active: ActiveRun, status: RunStatus, errorKind?: ErrorKind): Promise<void> {
    const { run, settings } = active;
    clearInterval(active.progressTimer);
    active.probeAbort?.abort();
    if (typeof active.browsed === "object") await active.browsed.remove();
    await this.stopWatchingParts(active);
    await Promise.all([...active.pendingStats]);
    const completed = status === "done";
    this.publishProgress(active, true, completed);
    if (completed && totalEligible(run.spec) && (run.progress?.processed ?? 0) > 0) {
      // Replace any inflated profile media_count in the cache with the actual downloadable post count.
      await this.deps.saveCachedTotal(totalCacheKey(run.spec), run.progress!.processed!).catch(() => {});
    }
    run.endedAt = new Date().toISOString();
    if (errorKind) run.errorKind = errorKind;
    // Only a run that reached nothing says something about the account; one that saved or skipped a file found it.
    if (active.problem && status !== "stopped" && coversWholeAccount(run.spec) && run.counts.saved === 0 && run.counts.skipped === 0) {
      run.accountProblem = active.problem;
    }
    if ((completed || run.sawAll) && !run.spec.simulate && !run.spec.postId && takesPosts(run.spec) && cutoffSiteOf(run.spec) !== null) {
      const tip = await this.deps.readArchiveTip(settings.mediaRoot, folderNameFor(run.spec)).catch(() => undefined);
      const newest = active.newestListed ?? tipForSpec(run.spec, tip);
      if (newest) run.newestPostId = newest;
    }
    await this.flushLog(active);
    this.emitCounts(run);
    if (!run.spec.simulate) await this.takeCaptions(active, completed);
    if (completed && !run.spec.simulate && mayBeSingle(run.spec)) await this.moveSingle(run);
    await this.setStatus(run, status);
    this.rememberFinished(run.id);
  }

  /** Before the file may move, since what was noted down goes by where the files are. */
  private async takeCaptions({ run, settings }: ActiveRun, completed: boolean): Promise<void> {
    const folder = folderNameFor(run.spec);
    try {
      if (!settings.saveCaptions) {
        if (run.counts.saved > 0) await markWhole(folder, false);
        return;
      }
      await takeCaptionNotes(settings.mediaRoot, { name: run.id });
      if (completed && run.counts.failed === 0 && readsEveryPost(run.spec)) await markWhole(folder, true);
    } catch (error) {
      console.warn("grabberX: could not save the captions of a download.", error);
    }
  }

  /** Before the end is told, so whoever hears of it finds the file where it stays. */
  private async moveSingle(run: Run): Promise<void> {
    const left = folderNameFor(run.spec);
    try {
      const folder = await this.deps.settleSingle(run);
      if (folder === null) return;
      run.spec = { ...run.spec, folder };
      await this.deps.dropEmptied(left);
    } catch (error) {
      console.error("grabberX: could not move a single file to its shared folder.", error);
    }
  }

  /** Pauses an account whose whole listing failed because it no longer exists, so bulk updates leave it out. */
  private async pauseIfGone(active: ActiveRun): Promise<boolean> {
    const { run, errorKinds } = active;
    if (!active.gone || !coversWholeAccount(run.spec)) return false;
    if (run.counts.saved > 0 || run.counts.skipped > 0 || errorKinds.has("auth") || errorKinds.has("rateLimit")) return false;
    try {
      await this.deps.pauseAccount(folderNameFor(run.spec));
      run.pausedAccount = true;
    } catch (error) {
      console.warn("grabberX: could not pause the updates of a missing account.", error);
    }
    return true;
  }

  private async sweep(run: Run, settings: Settings): Promise<void> {
    try {
      const dir = resolveAccountDir(settings.mediaRoot, folderNameFor(run.spec));
      await sweepPartFiles(dir);
      if (!run.spec.simulate) folderChanged(dir);
    } catch (error) {
      console.warn("grabberX: could not clean up unfinished files.", error);
    }
  }

  private rememberFinished(id: string): void {
    this.finished.push(id);
    while (this.finished.length > FINISHED_KEPT) {
      const oldest = this.finished.shift()!;
      this.runs.delete(oldest);
      this.feeds.delete(oldest);
    }
  }

  /** Whether the run is really going or waiting here, or is about to: its record is saved before it is registered. */
  private isHere(id: string): boolean {
    const run = this.runs.get(id);
    return this.reserved.has(id) || this.active.has(id) || (run !== undefined && isActiveStatus(run.status));
  }

  /**
   * Ends the records that say they are active while nothing here works on them: runs the app was closed on, or whose last
   * record couldn't be saved. They would stay in the history for good. Another process may own them; then they are left, and the
   * answer is false.
   */
  async endLost(): Promise<boolean> {
    await this.ready;
    return this.markInterrupted();
  }

  private async markInterrupted(): Promise<boolean> {
    if (!(await claimQueueLock())) return false;
    const stale = (await listRuns(Number.MAX_SAFE_INTEGER)).filter((run) => isActiveStatus(run.status) && !this.isHere(run.id));
    if (stale.length === 0) return true;
    const settings = await this.deps.getSettings().catch(() => undefined);
    for (const { id } of stale) {
      // It may have ended, and its record been saved, since the list was read.
      const run = await getRun(id);
      if (!run || !isActiveStatus(run.status) || this.isHere(id)) continue;
      const ended = this.runs.get(id);
      const over = ended ? cloneRun(ended) : { ...run, status: "interrupted" as const, endedAt: run.endedAt ?? new Date().toISOString() };
      await saveRun(over).catch((error: unknown) => console.error("grabberX: could not mark a run as interrupted.", error));
      // Another download in the folder is still writing its own unfinished files.
      if (settings && !this.findActive(folderNameFor(run.spec))) await this.sweep(run, settings);
    }
    return true;
  }
}

export const runQueue = globalSingleton("queue", () => new RunQueue());

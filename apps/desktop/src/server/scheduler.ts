import "server-only";
import {
  type PassResult,
  type ScheduleFrequency,
  type ScheduleState,
  frequencyKey,
  nextRunAt,
  passNotification,
  planSchedule,
} from "@grabberx/shared/lib/schedule";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import type { JobSpec, LibraryEntry, Run, Settings } from "@grabberx/shared/lib/spec";
import type { ArchiveTip } from "@grabberx/shared/lib/twitter-id";
import { siteKey } from "@grabberx/shared/lib/request-site";
import type { FolderSource } from "@/lib/folder-source";
import { isDue, isStoryDue, isToday, scaleFor, scoreOf, WINDOWS_PER_DAY } from "@/lib/update-pace";
import { contentOf, takesPosts } from "@grabberx/shared/lib/stories";
import { buildUpdateSpec, folderKey, groupRunsByFolder } from "@/lib/update-spec";
import { newOnList } from "@/lib/x-list";
import type { ListSweep } from "@/lib/x-list";
import { checkedOf, lookedAt } from "@/server/check-history";
import type { CheckHistory } from "@/server/check-history";
import { PER_CHECK } from "@/server/request-budget";
import { globalSingleton } from "@/server/singleton";
import { wantedOf } from "@/server/update-priority";

/** After a missed moment: one pass, a little later, so it does not race the first page load. */
export const CATCH_UP_DELAY_MS = 10_000;
/** While a manual run is queued or running, try again rather than interleave. */
export const RETRY_DELAY_MS = 5 * 60_000;
/** After this many retries the occurrence is given up and the next scheduled time takes over. */
export const MAX_RETRIES = 12;
/** How often an idle scheduler re-reads the clock and the saved plan, so a sleeping PC catches up. */
export const TICK_MS = 30_000;

/** How far back a pass reads the X List. */
const LIST_BACK_MS = 3 * 24 * 60 * 60_000;

const ALL_RUNS = Number.MAX_SAFE_INTEGER;

export interface SchedulerDeps {
  getSettings(): Promise<Settings>;
  getState(): Promise<ScheduleState>;
  saveState(state: ScheduleState): Promise<void>;
  listAccounts(): Promise<LibraryEntry[]>;
  listRuns(limit: number): Promise<Run[]>;
  /** Whose account each folder is, by `folderKey`. */
  sourcesOf(mediaRoot: string, folders: readonly string[], runs: readonly Run[]): Promise<Map<string, FolderSource>>;
  readArchiveTip?(mediaRoot: string, folder: string): Promise<ArchiveTip | undefined>;
  /** When the account's newest saved posts were made, newest first. */
  readPostTimes?(mediaRoot: string, folder: string): Promise<number[]>;
  /** When each account was last known to be up to date. */
  checkHistory?(): Promise<CheckHistory>;
  /** What the X List shows, when one is set up. */
  sweep?(settings: Settings, since: number): Promise<ListSweep | null>;
  /** Requests a site takes in one window, or null where they aren't counted. */
  perWindow?(site: string): Promise<number | null>;
  remember?(folder: string, checkedAt: number): Promise<void>;
  /** Runs that are queued, running or stopping right now. */
  activeRuns(): Run[];
  findActive(folder: string): Run | undefined;
  enqueue(spec: JobSpec, options?: { scheduled?: boolean }): Promise<Run>;
  waitFor(id: string): Promise<Run | undefined>;
  notify(body: string): void;
  now(): Date;
}

/**
 * Enqueues the same job as "Update all" on a timer. It never starts while a manual run is active or
 * queued, never starts a second pass of its own, and catches up once after the app was closed over a
 * scheduled time. The time rules themselves live in `packages/shared/src/lib/schedule.ts`.
 */
export class Scheduler {
  private readonly deps: SchedulerDeps;
  private timer?: NodeJS.Timeout;
  private started = false;
  private passRunning = false;
  private pendingPassAt?: number;
  private retries = 0;

  constructor(deps: SchedulerDeps) {
    this.deps = deps;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    void this.tick();
  }

  stop(): void {
    this.started = false;
    this.clearTimer();
  }

  /** After the schedule settings change: forget a pending catch-up and plan again from the file. */
  async refresh(): Promise<void> {
    if (!this.started) return;
    this.pendingPassAt = undefined;
    this.retries = 0;
    await this.tick();
  }

  async tick(): Promise<void> {
    if (!this.started) return;
    this.clearTimer();
    const deps = this.deps;
    let settings: Settings;
    try {
      settings = await deps.getSettings();
    } catch (error) {
      console.error("grabberX: could not read the settings for the update schedule.", error);
      this.arm(TICK_MS);
      return;
    }
    // A disabled schedule arms nothing; saving the settings calls refresh() and re-arms it.
    if (!settings.schedule.enabled) return;

    const now = deps.now();
    let dueAt: number;
    try {
      dueAt = await this.dueAt(settings, now);
    } catch (error) {
      console.error("grabberX: could not plan the next update.", error);
      this.arm(TICK_MS);
      return;
    }
    if (!this.started) return;
    if (this.passRunning) {
      this.arm(TICK_MS);
      return;
    }
    const wait = dueAt - now.getTime();
    if (wait > 0) {
      // The cap makes this a heartbeat: a PC that slept through the due time catches up on waking,
      // which a single long setTimeout would not.
      this.arm(Math.min(wait, TICK_MS));
      return;
    }
    await this.runPass(settings);
  }

  private async dueAt(settings: Settings, now: Date): Promise<number> {
    if (this.pendingPassAt !== undefined) return this.pendingPassAt;
    const deps = this.deps;
    const frequency = settings.schedule.frequency;
    const state = await deps.getState().catch((): ScheduleState => ({}));
    const plan = planSchedule(frequency, state, now);

    if (plan.catchUp) {
      // Whatever was missed, only one pass runs, and the plan moves to the next scheduled moment.
      this.pendingPassAt = now.getTime() + CATCH_UP_DELAY_MS;
      await this.persist(frequency, nextRunAt(frequency, now));
      return this.pendingPassAt;
    }
    if (state.nextDueAt !== plan.nextDueAt.toISOString() || state.frequency !== frequencyKey(frequency)) {
      await this.persist(frequency, plan.nextDueAt);
    }
    return plan.nextDueAt.getTime();
  }

  private async runPass(settings: Settings): Promise<void> {
    const deps = this.deps;
    const now = deps.now();
    const busy = deps.activeRuns().filter((run) => isActiveStatus(run.status));

    if (busy.length > 0) {
      // A manual run owns the session and the rate limit. Wait for it, but not forever: after the
      // last retry the next scheduled moment takes over.
      if (this.retries >= MAX_RETRIES) {
        this.retries = 0;
        this.pendingPassAt = undefined;
        await this.persist(settings.schedule.frequency, nextRunAt(settings.schedule.frequency, now));
        this.arm(TICK_MS);
        return;
      }
      this.retries += 1;
      this.pendingPassAt = now.getTime() + RETRY_DELAY_MS;
      this.arm(RETRY_DELAY_MS);
      return;
    }

    this.passRunning = true;
    this.pendingPassAt = undefined;
    this.retries = 0;
    try {
      // Move the plan on before the pass: a crash in the middle must not replay it at the next launch.
      await this.persist(settings.schedule.frequency, nextRunAt(settings.schedule.frequency, now));
      const ids = await this.enqueuePass(settings);
      if (ids.length > 0) {
        const finished = await Promise.all(ids.map((id) => deps.waitFor(id)));
        this.notify(finished);
      }
    } catch (error) {
      console.error("grabberX: the scheduled update pass failed.", error);
    } finally {
      this.passRunning = false;
      if (this.started) this.arm(TICK_MS);
    }
  }

  private async enqueuePass(settings: Settings): Promise<string[]> {
    const deps = this.deps;
    const [accounts, runs] = await Promise.all([deps.listAccounts(), deps.listRuns(ALL_RUNS)]);
    const now = deps.now().getTime();
    const history = (await deps.checkHistory?.().catch(() => undefined)) ?? { accounts: {} };
    const grouped = groupRunsByFolder(runs);
    // Drive-only accounts have no local folder or archive.sqlite3, so updating them would re-download from scratch.
    const here = accounts.filter((entry) => !entry.remote);
    // Read first: it can take back a pause that was a mistake.
    const sources = await deps.sourcesOf(settings.mediaRoot, here.map((entry) => entry.folder), runs);
    const paused = new Set((await deps.getSettings()).pausedAccounts.map(folderKey));
    const due = here.filter((entry) => !paused.has(folderKey(entry.folder)));
    const candidates = await Promise.all(
      due.map(async (entry) => {
          const known = checkedOf(history, entry.folder, grouped.get(folderKey(entry.folder)) ?? []);
          const worth = await wantedOf(settings.mediaRoot, entry.folder, history, now, deps.readPostTimes ?? (async () => []));
          const built = buildUpdateSpec(entry.folder, entry, runs, settings, { from: sources?.get(folderKey(entry.folder)) });
          const content = built.ok ? contentOf(built.data.spec) : [];
          const lastAt = built.ok ? lookedAt(known, built.data.spec) : known.checkedAt;
          return {
            entry, known, lastAt, wanted: worth.wanted, dated: worth.known, site: built.ok ? siteKey(built.data.spec) : "", score: scoreOf(lastAt, worth.wanted, now),
            cost: Math.max(1, content.length), daily: content.includes("stories"), posts: built.ok && takesPosts(built.data.spec), nothing: !built.ok,
          };
        }),
    );
    // Most worth asking first: when a site stops the pass short, what it left out only gains on the rest.
    candidates.sort((a, b) => Number(b.score > a.score) - Number(a.score > b.score) || (a.entry.folder < b.entry.folder ? -1 : 1));
    // What a day's updates ask for should fit in a few of the site's windows, which leaves the others for the user.
    const turn = new Set<string>();
    const nextPassAt = nextRunAt(settings.schedule.frequency, deps.now()).getTime();
    for (const site of new Set(candidates.map((candidate) => candidate.site))) {
      const room = (await deps.perWindow?.(site).catch(() => null)) ?? null;
      const perDay = room === null ? Infinity : (room * WINDOWS_PER_DAY) / PER_CHECK;
      const own = candidates.filter((candidate) => candidate.site === site);
      const scale = scaleFor(own, perDay);
      // How often an account posts says nothing about its stories, and those are gone after a day. They get what the
      // posts leave of the day's requests, so with too many accounts the ones that waited longest go first.
      let asked = 0;
      for (const { entry, known, lastAt, cost, wanted, dated, posts, daily, nothing } of own) {
        if (isToday(Math.max(known.directAt ?? 0, known.storiesTriedAt ?? 0, known.highlightsAt ?? 0), now)) asked += cost;
        // Highlights by themselves stay where they are, so they have the pace of posts, whether those can be dated or not.
        const waits = (dated || !posts) && !isDue(lastAt, wanted, scale, now);
        if (nothing || waits || (daily && !posts)) continue;
        asked += cost;
        turn.add(entry.folder);
      }
      for (const { entry, known, cost, daily } of own) {
        if (!daily || turn.has(entry.folder) || !isStoryDue(known, nextPassAt, now) || asked + cost > perDay) continue;
        asked += cost;
        turn.add(entry.folder);
      }
    }
    const sweep = settings.xList ? await deps.sweep?.(settings, now - LIST_BACK_MS).catch(() => null) : null;

    const ids: string[] = [];
    for (const { entry, known } of candidates) {
      // An account that is already queued or running is left alone: a second run would wait behind
      // the first, and the queue refuses two at once on one archive anyway.
      if (deps.findActive(entry.folder)) continue;
      const archiveTip = deps.readArchiveTip
        ? await deps.readArchiveTip(settings.mediaRoot, entry.folder).catch(() => undefined)
        : undefined;
      const built = buildUpdateSpec(entry.folder, entry, runs, settings, { archiveTip, from: sources?.get(folderKey(entry.folder)) });
      if (!built.ok) {
        console.warn(`grabberX: the scheduled update skipped ${entry.folder}: ${built.error}`);
        continue;
      }
      const listed = sweep ? newOnList(sweep, { spec: built.data.spec, ...known }, now) : null;
      if (listed === 0) {
        await deps.remember?.(entry.folder, now);
        continue;
      }
      if (listed === null && settings.skipQuietAccounts && !turn.has(entry.folder)) continue;
      try {
        const run = await deps.enqueue(built.data.spec, { scheduled: true });
        ids.push(run.id);
      } catch (error) {
        console.error(`grabberX: could not queue the scheduled update for ${entry.folder}.`, error);
      }
    }
    return ids;
  }

  private notify(finished: ReadonlyArray<Run | undefined>): void {
    const runs = finished.filter((run): run is Run => run !== undefined);
    const summary: PassResult = {
      saved: runs.reduce((total, run) => total + run.counts.saved, 0),
      accounts: runs.filter((run) => run.counts.saved > 0).length,
      failed: runs.filter((run) => run.status === "failed").length,
      authFailed: runs.filter((run) => run.status === "failed" && run.errorKind === "auth").length,
    };
    const body = passNotification(summary);
    if (!body) return;
    try {
      this.deps.notify(body);
    } catch (error) {
      console.error("grabberX: could not show the update notification.", error);
    }
  }

  private async persist(frequency: ScheduleFrequency, nextDueAt: Date): Promise<void> {
    await this.deps
      .saveState({ nextDueAt: nextDueAt.toISOString(), frequency: frequencyKey(frequency) })
      .catch((error: unknown) => {
        console.error("grabberX: could not save the update schedule.", error);
      });
  }

  private arm(ms: number): void {
    this.clearTimer();
    if (!this.started) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.tick();
    }, Math.max(0, ms));
    // A timer must not keep a short-lived process (a test, `next build`) alive.
    this.timer.unref?.();
  }

  private clearTimer(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}

async function defaultDeps(): Promise<SchedulerDeps> {
  const [queueModule, store, library, archive, checks, list, folders, { requestBudget }, { startProcess }] = await Promise.all([
    import("@/server/run-queue"),
    import("@/server/store"),
    import("@/server/library"),
    import("@/server/archive"),
    import("@/server/check-history"),
    import("@/server/x-list"),
    import("@/server/folder-site"),
    import("@/server/request-budget"),
    import("@/server/runner"),
  ]);
  const queue = queueModule.runQueue;
  return {
    getSettings: store.getSettings,
    getState: store.getScheduleState,
    saveState: store.saveScheduleState,
    listAccounts: library.listAccounts,
    listRuns: store.listRuns,
    sourcesOf: folders.settleFolderSources,
    readArchiveTip: archive.readArchiveTip,
    readPostTimes: archive.readPostTimes,
    checkHistory: checks.readCheckHistory,
    sweep: (settings, since) => list.sweepList({ startProcess, budget: requestBudget, now: Date.now }, settings, since),
    perWindow: (site) => requestBudget.perWindow(site),
    remember: (folder, checkedAt) =>
      checks.changeCheckHistory((history) => {
        history.accounts[folderKey(folder)] = { ...history.accounts[folderKey(folder)], checkedAt };
      }),
    activeRuns: () => queue.list(),
    findActive: (folder) => queue.findActive(folder),
    enqueue: (spec, options) => queue.enqueue(spec, options),
    waitFor: (id) => queue.waitFor(id),
    notify: notifyShell,
    now: () => new Date(),
  };
}

/**
 * The Electron shell starts the server as a utility process. A pass that finishes while the window
 * is closed in the tray has no page to speak to, so the notice goes up to the shell.
 */
function notifyShell(body: string): void {
  const { parentPort } = process as unknown as { parentPort?: { postMessage(message: unknown): void } };
  try {
    parentPort?.postMessage({ kind: "scheduled-pass", body });
  } catch (error) {
    console.error("grabberX: could not pass the update notification to the shell.", error);
  }
}

const holder = () => globalSingleton("scheduler", () => ({ instance: undefined as Promise<Scheduler> | undefined }));

export function startScheduler(): void {
  void (holder().instance ??= defaultDeps().then((deps) => new Scheduler(deps))).then(
    (scheduler) => scheduler.start(),
    (error: unknown) => console.error("grabberX: could not start the update schedule.", error),
  );
}

/** The scheduler if one was started. A process without one, such as a route test, creates no timers. */
const started = async () => holder().instance?.catch(() => undefined);

export async function stopScheduler(): Promise<void> {
  (await started())?.stop();
}

/** Called after the schedule settings change. */
export async function refreshScheduler(): Promise<void> {
  await (await started())?.refresh();
}

import "server-only";
import { mkdir, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { buildCommand, stepTargetDir, WORKER_PARTS_DIR } from "@grabberx/shared/lib/command";
import { coversWholeAccount, isAccountGoneLine } from "@/lib/account-gone";
import { pickErrorKind } from "@/lib/error-kind";
import { classifyError } from "@/lib/parse-line";
import { postIdOf, ProgressTracker, totalEligible } from "@grabberx/shared/lib/progress";
import { compareRunIds } from "@/lib/run-order";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import { cutoffSiteOf, tipForSpec } from "@grabberx/shared/lib/twitter-id";
import type {
  ErrorKind,
  JobSpec,
  Run,
  RunEvent,
  RunStatus,
  Settings,
  Step,
  StreamEvent,
} from "@grabberx/shared/lib/spec";
import { PartWatcher, partKey } from "@/server/part-watch";
import { readArchiveTip as defaultReadArchiveTip } from "@/server/archive";
import { resolveAccountDir } from "@/server/paths";
import { folderChanged } from "@/server/warm-signal";
import { startProcess, sweepPartFiles } from "@/server/runner";
import type { ProcessHandle, StartProcess } from "@/server/runner";
import { globalSingleton } from "@/server/singleton";
import { dropCheckResult } from "@/server/update-check-store";
import { probeTotal as defaultProbeTotal, totalCacheKey } from "@/server/total-probe";
import type { ProbeOptions, ProbeTotal } from "@/server/total-probe";
import { startWorkers } from "@/server/workers";
import {
  appendLog,
  claimQueueLock,
  getRun,
  getSettings as loadSettings,
  setAccountPaused,
  isValidRunId,
  listRuns,
  pruneRuns,
  saveCachedTotal as defaultSaveCachedTotal,
  saveRun,
} from "@/server/store";

const BUFFERED_EVENTS = 500;
const LOG_FLUSH_MS = 250;
const LOG_FLUSH_BYTES = 64 * 1024;
const FINISHED_KEPT = 50;
const PROGRESS_TICK_MS = 1000;

const TERMINAL: ReadonlySet<RunStatus> = new Set([
  "done",
  "failed",
  "stopped",
  "interrupted",
]);

export function isTerminalStatus(status: RunStatus): boolean {
  return TERMINAL.has(status);
}

function normalizeFolder(folder: string): string {
  return process.platform === "win32" ? folder.toLowerCase() : folder;
}

function sameFolder(a: Run, b: Run): boolean {
  return normalizeFolder(folderNameFor(a.spec)) === normalizeFolder(folderNameFor(b.spec));
}

/**
 * Scheduling rule. Deliberately a separate pure function: the exact policy is expected to change
 * once "Update all" lands, and a table test is cheaper than a queue test.
 */
export function canStart(next: Run, running: Run[], limit: number): boolean {
  // Previews (spec.simulate) wait like downloads: --simulate still opens the account's archive.sqlite3.
  return running.length < limit && !running.some((run) => sameFolder(run, next));
}

function timeStamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return [
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`,
  ].join("T");
}

function cloneRun(run: Run): Run {
  return structuredClone(run);
}

interface QueueDeps {
  getSettings?: () => Promise<Settings>;
  startProcess?: StartProcess;
  probeTotal?: ProbeTotal;
  readArchiveTip?: typeof defaultReadArchiveTip;
  saveCachedTotal?: typeof defaultSaveCachedTotal;
  pauseAccount?: (folder: string) => Promise<unknown>;
}

interface ActiveRun {
  run: Run;
  stopRequested: boolean;
  handle?: ProcessHandle;
  finished: Promise<void>;
  tracker: ProgressTracker;
  mediaRoot: string;
  /** File-size lookups still in flight, so the closing numbers wait for them. */
  pendingStats: Set<Promise<void>>;
  /** Follows the current step's unfinished files; read once per tick for the speed. */
  parts?: PartWatcher;
  partPoll?: Promise<void>;
  progressTimer?: NodeJS.Timeout;
  probeAbort?: AbortController;
  /** Set once the run passed its count and asked for a fresh one, so it asks at most once. */
  totalRefreshed?: boolean;
  settings: Settings;
  /** Kinds seen so far, not the lines: a verbose run can log error lines without end. */
  errorKinds: Set<ErrorKind>;
  /** A line said the account is deleted, suspended or taken down. */
  gone?: boolean;
  logBuffer: string[];
  logBytes: number;
  logChain: Promise<void>;
  logTimer?: NodeJS.Timeout;
  lateFlush?: NodeJS.Timeout;
}

export class RunQueue {
  private readonly deps: Required<QueueDeps>;
  private readonly ready: Promise<void>;
  private readonly runs = new Map<string, Run>();
  /** Ids claimed by an enqueue that has not finished saving yet; see `allocateRunId`. */
  private readonly reserved = new Set<string>();
  private readonly requestOrder = new Map<string, number>();
  private requestCount = 0;
  private readonly active = new Map<string, ActiveRun>();
  private readonly buffers = new Map<string, RunEvent[]>();
  private readonly latestCounts = new Map<string, RunEvent>();
  private readonly latestStatus = new Map<string, RunEvent>();
  private readonly latestProgress = new Map<string, RunEvent>();
  private readonly statusWrites = new Map<string, Promise<void>>();
  private readonly listeners = new Map<string, Set<(event: StreamEvent) => void>>();
  private readonly finished: string[] = [];
  private idLock: Promise<void> = Promise.resolve();
  private pumping = false;
  private closing = false;
  private pumpAgain = false;

  constructor(deps: QueueDeps = {}) {
    this.deps = {
      getSettings: deps.getSettings ?? loadSettings,
      startProcess: deps.startProcess ?? startProcess,
      probeTotal: deps.probeTotal ?? defaultProbeTotal,
      readArchiveTip: deps.readArchiveTip ?? defaultReadArchiveTip,
      saveCachedTotal: deps.saveCachedTotal ?? defaultSaveCachedTotal,
      pauseAccount: deps.pauseAccount ?? ((folder) => setAccountPaused(folder, true)),
    };
    this.ready = this.markInterrupted().catch((error: unknown) => {
      console.error("grabberX: could not clean up interrupted runs.", error);
    });
  }

  whenReady(): Promise<void> {
    return this.ready;
  }

  async enqueue(spec: JobSpec, options: { scheduled?: boolean; remote?: boolean } = {}): Promise<Run> {
    await this.ready;
    const settings = await this.deps.getSettings();
    const steps = buildCommand(spec, {
      mediaRoot: settings.mediaRoot,
      cookies: settings.cookies,
    });
    const id = await this.nextRunId(folderNameFor(spec));
    this.requestOrder.set(id, (this.requestCount += 1));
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
    } catch (error) {
      this.reserved.delete(id);
      this.requestOrder.delete(id);
      throw error;
    }
    // The record is on disk, so `runs` now guards the id and the reservation is no longer needed.
    this.reserved.delete(id);
    this.runs.set(run.id, run);
    this.buffers.set(run.id, []);
    this.latestStatus.set(run.id, { t: "status", status: "queued", stepIndex: 0 });
    if (!spec.simulate) dropCheckResult(folderNameFor(spec));
    await this.pump();
    return cloneRun(run);
  }

  async stop(id: string): Promise<boolean> {
    await this.ready;
    if (!isValidRunId(id)) return false;
    const run = this.runs.get(id) ?? (await getRun(id));
    if (!run) return false;

    if (run.status === "queued") {
      run.endedAt = new Date().toISOString();
      await this.setStatus(run, "stopped");
      this.rememberFinished(id);
      return true;
    }

    const active = this.active.get(id);
    if (!active) return false;
    active.stopRequested = true;
    if (run.status !== "stopping") {
      await this.setStatus(run, "stopping");
    }
    await active.handle?.stop();
    await active.finished;
    return true;
  }

  /** Cancels every run currently waiting in the queue, leaving running downloads alone. */
  async clearQueued(): Promise<number> {
    await this.ready;
    const queuedIds = this.queuedInOrder().map((run) => run.id);
    if (queuedIds.length === 0) return 0;
    const results = await Promise.all(queuedIds.map((id) => this.stop(id)));
    return results.filter(Boolean).length;
  }

  /** Stops all queued runs first (so nothing new starts) and then stops every running download. */
  async stopAll(): Promise<number> {
    await this.ready;
    const queuedCount = await this.clearQueued();
    const activeIds = [...this.active.keys()];
    const activeResults = await Promise.all(activeIds.map((id) => this.stop(id)));
    return queuedCount + activeResults.filter(Boolean).length;
  }

  /**
   * Stops every active run (taskkill on the tree, then the `.part` sweep) and starts nothing new, for when
   * the app is quitting. Runs still queued keep their record and are cleaned up on the next start.
   */
  async shutdown(): Promise<void> {
    await this.ready;
    this.closing = true;
    await Promise.all([...this.active.keys()].map((id) => this.stop(id)));
  }

  get(id: string): Run | undefined {
    const run = this.runs.get(id);
    return run ? cloneRun(run) : undefined;
  }

  list(): Run[] {
    return [...this.runs.values()].filter((run) => isActiveStatus(run.status)).map(cloneRun);
  }

  findActive(folder: string): Run | undefined {
    const wanted = normalizeFolder(folder);
    for (const run of this.runs.values()) {
      if (!isActiveStatus(run.status)) continue;
      if (normalizeFolder(folderNameFor(run.spec)) === wanted) return cloneRun(run);
    }
    return undefined;
  }

  queuePosition(id: string): number {
    const index = this.queuedInOrder().findIndex((run) => run.id === id);
    return index === -1 ? 0 : index + 1;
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
        const left = this.requestOrder.get(a.id);
        const right = this.requestOrder.get(b.id);
        if (left !== undefined && right !== undefined) return left - right;
        // No request number (not queued through enqueue): fall back to the id, oldest first.
        return compareRunIds(b.id, a.id);
      });
  }

  /** Starts queued runs that can run now, e.g. after the concurrency limit was raised in Settings. */
  async resume(): Promise<void> {
    await this.ready;
    await this.pump();
  }

  subscribe(id: string, listener: (event: StreamEvent) => void): () => void {
    let set = this.listeners.get(id);
    if (!set) {
      set = new Set();
      this.listeners.set(id, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(id);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.listeners.delete(id);
    };
  }

  snapshot(id: string): { run: Run; events: RunEvent[] } | undefined {
    const run = this.runs.get(id);
    if (!run) return undefined;
    const events = [...(this.buffers.get(id) ?? [])];
    const counts = this.latestCounts.get(id);
    if (counts) events.push(counts);
    const progress = this.latestProgress.get(id);
    if (progress) events.push(progress);
    const status =
      this.latestStatus.get(id) ??
      ({ t: "status", status: run.status, stepIndex: run.stepIndex } satisfies RunEvent);
    events.push(status);
    return { run: cloneRun(run), events };
  }

  /**
   * Resolves with the run once it reaches a terminal status. The scheduler uses it to know when a
   * whole pass has finished, without polling. An unknown or already finished run resolves at once.
   */
  waitFor(id: string): Promise<Run | undefined> {
    const finished = this.runs.get(id);
    if (!finished || isTerminalStatus(finished.status)) {
      return Promise.resolve(finished ? cloneRun(finished) : undefined);
    }
    return new Promise<Run | undefined>((resolve) => {
      const settle = (): void => {
        const run = this.runs.get(id);
        if (run && !isTerminalStatus(run.status)) return;
        unsubscribe();
        resolve(run ? cloneRun(run) : undefined);
      };
      const unsubscribe = this.subscribe(id, settle);
      // The status can change between the read above and the subscription.
      settle();
    });
  }

  /** Serialized so two enqueues in the same tick cannot both claim the same id. */
  private nextRunId(folder: string): Promise<string> {
    const allocated = this.idLock.then(() => this.allocateRunId(folder));
    this.idLock = allocated.then(
      () => {},
      () => {},
    );
    return allocated;
  }

  private async allocateRunId(folder: string): Promise<string> {
    const base = `${timeStamp(new Date())}_${folder}`;
    let id = base;
    let attempt = 1;
    // `reserved` covers the window where an enqueue has claimed an id but has not saved (and so has
    // not registered) it yet. Without it, two enqueues in one second would pick the same id.
    while (this.runs.has(id) || this.reserved.has(id) || (await getRun(id)) !== undefined) {
      attempt += 1;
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
        for (const run of this.queuedInOrder()) {
          // The list is a snapshot, and beginRun awaits: a queued run can be stopped, and a running
          // one can end, meanwhile. Both are read fresh for every candidate.
          if (run.status !== "queued") continue;
          const running = [...this.active.values()].map((entry) => entry.run);
          if (!canStart(run, running, settings.concurrency)) continue;
          await this.beginRun(run, settings);
        }
      } while (this.pumpAgain);
    } finally {
      this.pumping = false;
    }
  }

  private async beginRun(run: Run, settings: Settings): Promise<void> {
    // spawn() reports a missing working directory as ENOENT, which would read as "gallery-dl not found".
    await mkdir(settings.mediaRoot, { recursive: true }).catch(() => {});
    // A Stop can land during that await. It has already marked the run stopped and told the user so,
    // so the run must not start after all.
    if (run.status !== "queued") return;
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
      mediaRoot: settings.mediaRoot,
      settings,
      pendingStats: new Set(),
      errorKinds: new Set(),
      logBuffer: [],
      logBytes: 0,
      logChain: Promise.resolve(),
    };
    // `finished` is a real promise before the first await: a Stop that lands during the status write
    // below must wait for the work, not resolve against a placeholder. The gate holds the run until
    // the "running" status is saved, and `execute` then sees any stop that arrived meanwhile.
    active.finished = gate.then(() =>
      this.execute(active, settings).catch((error: unknown) =>
        this.failUnexpected(active, settings, error),
      ),
    );
    this.active.set(run.id, active);
    active.progressTimer = setInterval(() => {
      this.pollParts(active);
      this.publishProgress(active);
    }, PROGRESS_TICK_MS);
    active.progressTimer.unref?.();
    this.startProbe(active, settings);
    try {
      await this.setStatus(run, "running");
    } finally {
      openGate();
    }
  }

  private async execute(active: ActiveRun, settings: Settings): Promise<void> {
    const { run } = active;
    for (let index = 0; index < run.steps.length; index += 1) {
      // Checked before the write too: once Stop has set "stopping", writing "running" would undo it.
      if (active.stopRequested) break;
      if (index > 0) await this.setStatus(run, "running", index);
      // Stop can land while that status write is in flight. Recheck right before spawning, so no
      // process starts once a stop was requested.
      if (active.stopRequested) break;
      const step = run.steps[index]!;
      const handle = await this.startStep(active, settings, step);
      active.handle = handle;
      // Creating a parallel step's folder awaits; a Stop that landed meanwhile found no handle to stop.
      if (active.stopRequested) await handle.stop();
      const result = await handle.done;
      active.handle = undefined;
      if (step.workers) await this.removeWorkerParts(run, settings);
      if (result.exitCode !== null) run.exitCode = result.exitCode;
      if (active.stopRequested) break;
      if (result.spawnError) {
        await this.sweep(active.run, settings);
        await this.finalize(active, settings, "failed", {
          errorKind: result.spawnError === "ENOENT" ? "binaryMissing" : "unknown",
        });
        return;
      }
      if (result.exitCode !== 0) {
        await this.sweep(active.run, settings);
        const gone = await this.pauseIfGone(active);
        await this.finalize(active, settings, "failed", {
          errorKind: gone ? "notFound" : pickErrorKind(active.errorKinds),
        });
        return;
      }
    }

    if (active.stopRequested) {
      await this.sweep(active.run, settings);
      await this.finalize(active, settings, "stopped");
      return;
    }
    await this.sweep(active.run, settings);
    await this.finalize(active, settings, "done");
  }

  /** One gallery-dl process, or for a parallel step its workers as one handle, log lines tagged "[2/4]". */
  private async startStep(active: ActiveRun, settings: Settings, step: Step): Promise<ProcessHandle> {
    const start = (argv: string[], tag?: string): ProcessHandle =>
      this.deps.startProcess({
        exe: settings.galleryDlPath,
        argv,
        cwd: settings.mediaRoot,
        onEvent: (event) => this.handleEvent(active, event),
        onRaw: (stream, line) => this.handleRaw(active, stream, tag ? `${tag} ${line}` : line),
      });
    const workers = step.workers;
    await this.watchPartsOf(active, settings, step);
    if (!workers || workers.length < 2) return start(step.argv);
    // gallery-dl creates a missing folder in a way that fails if another worker created it a moment earlier.
    // A preview writes nothing, so it creates no folder either.
    if (!active.run.spec.simulate) {
      try {
        await mkdir(stepTargetDir(active.run.spec, settings, step.label), { recursive: true });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.handleRaw(active, "stderr", `grabberX: could not create the folder for parallel downloads (${reason}); downloading one file at a time.`);
        return start(step.argv);
      }
    }
    return startWorkers(workers.map((argv, index) => () => start(argv, `[${index + 1}/${workers.length}]`)));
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

  private handleEvent(active: ActiveRun, event: RunEvent): void {
    const { run } = active;
    switch (event.t) {
      case "file":
        if (event.kind === "saved") {
          run.counts.saved += 1;
          this.recordSavedFile(active, event.path);
        } else {
          run.counts.skipped += 1;
          active.tracker.recordSkip(Date.now(), postIdOf(event.path));
        }
        this.buffer(run.id, event);
        this.emit(run.id, event);
        this.emitCounts(run);
        break;
      case "log":
        if (event.level === "error") {
          run.counts.failed += 1;
          const kind = classifyError(event.line);
          if (kind) active.errorKinds.add(kind);
          if (isAccountGoneLine(event.line, run.spec)) active.gone = true;
        }
        this.buffer(run.id, event);
        this.emit(run.id, event);
        if (event.level === "error") this.emitCounts(run);
        break;
      case "wait":
        this.buffer(run.id, event);
        this.emit(run.id, event);
        break;
      default:
        // counts and status belong to the queue, not to the parser.
        break;
    }
  }

  /** The size comes from the file itself: gallery-dl prints only the path. A file that cannot be read counts as 0 bytes. */
  private recordSavedFile(active: ActiveRun, path: string): void {
    const post = postIdOf(path);
    if (active.run.spec.simulate) {
      active.tracker.record(Date.now(), 0, { post });
      return;
    }
    const full = resolve(active.mediaRoot, path);
    const key = partKey(full);
    // A date layout only reveals its folders as files land in them.
    void active.parts?.watch(dirname(full));
    const lookup: Promise<void> = stat(full)
      .then(
        (info) => active.tracker.record(Date.now(), info.size, { key, post }),
        () => active.tracker.record(Date.now(), 0, { key, post }),
      )
      .finally(() => {
        active.pendingStats.delete(lookup);
      });
    active.pendingStats.add(lookup);
  }

  /**
   * Where this step's `.part` files appear: each parallel worker's own folder, or beside the final files. A
   * fixed layout names that folder up front; other layouts add theirs as files are saved. Awaited before the
   * step starts, so `.part` files left by an earlier run are seeded, not counted as this run's download.
   */
  private async watchPartsOf(active: ActiveRun, settings: Settings, step: Step): Promise<void> {
    await this.stopWatchingParts(active);
    const { spec } = active.run;
    if (spec.simulate) return;
    const tracker = active.tracker;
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
      dirs.push(resolve(settings.mediaRoot, stepTargetDir(spec, settings, step.label)));
    }
    await Promise.all(dirs.map((dir) => parts.watch(dir)));
  }

  /** One reading at a time: a slow disk must not pile up overlapping reads. */
  private pollParts(active: ActiveRun): void {
    const parts = active.parts;
    if (active.partPoll || !parts) return;
    active.partPoll = parts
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
  private startProbe(active: ActiveRun, settings: Settings, options: ProbeOptions = {}): void {
    const abort = new AbortController();
    active.probeAbort = abort;
    void this.deps
      .probeTotal(active.run.spec, settings, abort.signal, options)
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
      this.startProbe(active, active.settings, { refresh: true });
    }
    run.progress = progress;
    const event: RunEvent = { t: "progress", progress };
    this.latestProgress.set(run.id, event);
    this.emit(run.id, event);
  }

  private handleRaw(active: ActiveRun, _stream: "stdout" | "stderr", line: string): void {
    const chunk = `${line}\n`;
    active.logBuffer.push(chunk);
    active.logBytes += chunk.length;
    if (active.logBytes >= LOG_FLUSH_BYTES) {
      void this.flushLog(active);
      return;
    }
    if (!this.active.has(active.run.id)) {
      // Finalize already cleared the interval. Late lines share one single-shot flush instead of
      // arming an interval nobody would clear, or writing once per line.
      if (!active.lateFlush) {
        active.lateFlush = setTimeout(() => {
          active.lateFlush = undefined;
          void this.flushLog(active);
        }, LOG_FLUSH_MS);
      }
      return;
    }
    if (active.logTimer) return;
    active.logTimer = setInterval(() => {
      void this.flushLog(active);
    }, LOG_FLUSH_MS);
    active.logTimer.unref?.();
  }

  private flushLog(active: ActiveRun): Promise<void> {
    if (active.logBuffer.length === 0) return active.logChain;
    const chunk = active.logBuffer.join("");
    active.logBuffer = [];
    active.logBytes = 0;
    const id = active.run.id;
    active.logChain = active.logChain
      .then(() => appendLog(id, chunk))
      .catch((error: unknown) => {
        console.error("grabberX: could not write the run log.", error);
      });
    return active.logChain;
  }

  private buffer(id: string, event: RunEvent): void {
    const events = this.buffers.get(id) ?? [];
    events.push(event);
    if (events.length > BUFFERED_EVENTS) events.splice(0, events.length - BUFFERED_EVENTS);
    this.buffers.set(id, events);
  }

  private emit(id: string, event: StreamEvent): void {
    const listeners = this.listeners.get(id);
    if (!listeners) return;
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch (error) {
        console.error("grabberX: an event listener failed.", error);
      }
    }
  }

  private emitCounts(run: Run): void {
    const event: RunEvent = {
      t: "counts",
      saved: run.counts.saved,
      skipped: run.counts.skipped,
      failed: run.counts.failed,
    };
    this.latestCounts.set(run.id, event);
    this.emit(run.id, event);
  }

  /**
   * Status writes are chained per run. `saveRun` is a file write, and two overlapping writes could
   * land in the opposite order, leaving a stale status on disk (History would then show a run as
   * running long after it ended). Chaining also keeps the status events in order.
   */
  private setStatus(
    run: Run,
    status: RunStatus,
    stepIndex: number = run.stepIndex,
  ): Promise<void> {
    run.status = status;
    run.stepIndex = stepIndex;
    const event: RunEvent = { t: "status", status, stepIndex };
    this.latestStatus.set(run.id, event);
    const previous = this.statusWrites.get(run.id) ?? Promise.resolve();
    const write: Promise<void> = previous
      .catch(() => {})
      .then(() => saveRun(run))
      .catch((error: unknown) => {
        console.error("grabberX: could not save the run record.", error);
      })
      .then(() => {
        this.emit(run.id, event);
      });
    this.statusWrites.set(run.id, write);
    return write;
  }

  private async finalize(
    active: ActiveRun,
    settings: Settings,
    status: RunStatus,
    extra: { errorKind?: ErrorKind } = {},
  ): Promise<void> {
    const { run } = active;
    if (!this.active.has(run.id)) return;
    this.active.delete(run.id);
    if (active.progressTimer) {
      clearInterval(active.progressTimer);
      active.progressTimer = undefined;
    }
    active.probeAbort?.abort();
    await this.stopWatchingParts(active);
    await Promise.all([...active.pendingStats]);
    const completed = status === "done";
    this.publishProgress(active, true, completed);
    if (completed && totalEligible(run.spec) && (run.progress?.processed ?? 0) > 0) {
      // Replace any inflated profile media_count in the cache with the actual downloadable post count.
      await this.deps
        .saveCachedTotal(totalCacheKey(run.spec), run.progress!.processed!)
        .catch(() => {});
    }
    if (active.logTimer) {
      clearInterval(active.logTimer);
      active.logTimer = undefined;
    }
    run.endedAt = new Date().toISOString();
    if (extra.errorKind) run.errorKind = extra.errorKind;
    if (status === "done" && !run.spec.simulate && !run.spec.postId && cutoffSiteOf(run.spec) !== null) {
      const tip = await this.deps
        .readArchiveTip(settings.mediaRoot, folderNameFor(run.spec))
        .catch(() => undefined);
      const newest = tipForSpec(run.spec, tip);
      if (newest) run.newestPostId = newest;
    }
    await this.flushLog(active);
    this.emitCounts(run);
    await this.setStatus(run, status);
    this.rememberFinished(run.id);
    await this.pump();
    void pruneRuns(settings.historyRetention).catch((error: unknown) => {
      console.error("grabberX: could not prune run history.", error);
    });
  }

  /** Pauses an account whose whole listing failed because it no longer exists, so bulk updates leave it out. */
  private async pauseIfGone(active: ActiveRun): Promise<boolean> {
    const { run, errorKinds } = active;
    if (!active.gone || !coversWholeAccount(run.spec)) return false;
    if (run.counts.saved > 0 || run.counts.skipped > 0 || errorKinds.has("auth") || errorKinds.has("rateLimit")) {
      return false;
    }
    try {
      await this.deps.pauseAccount(folderNameFor(run.spec));
      run.pausedAccount = true;
    } catch (error) {
      console.warn("grabberX: could not pause the updates of a missing account.", error);
    }
    return true;
  }

  private async failUnexpected(
    active: ActiveRun,
    settings: Settings,
    error: unknown,
  ): Promise<void> {
    console.error("grabberX: a run failed unexpectedly.", error);
    await this.finalize(active, settings, "failed", { errorKind: "unknown" });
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
      const oldest = this.finished.shift();
      if (!oldest) break;
      this.runs.delete(oldest);
      this.buffers.delete(oldest);
      this.latestCounts.delete(oldest);
      this.latestStatus.delete(oldest);
      this.latestProgress.delete(oldest);
      this.statusWrites.delete(oldest);
      this.requestOrder.delete(oldest);
    }
  }

  private async markInterrupted(): Promise<void> {
    if (!(await claimQueueLock())) return;
    const persisted = await listRuns(Number.MAX_SAFE_INTEGER);
    const stale = persisted.filter((run) => isActiveStatus(run.status));
    if (stale.length === 0) return;
    let settings: Settings | undefined;
    try {
      settings = await this.deps.getSettings();
    } catch {
      settings = undefined;
    }
    for (const run of stale) {
      run.status = "interrupted";
      run.endedAt = run.endedAt ?? new Date().toISOString();
      try {
        await saveRun(run);
      } catch (error) {
        console.error("grabberX: could not mark a run as interrupted.", error);
      }
      if (!settings) continue;
      await this.sweep(run, settings);
    }
  }
}

export const runQueue = globalSingleton("queue", () => new RunQueue());

import "server-only";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { identityStep } from "@grabberx/shared/lib/account-id";
import type { CaptionFill } from "@grabberx/shared/lib/caption-fill";
import { captionStep } from "@grabberx/shared/lib/caption-step";
import { checkSteps, isTikTokStep, pageStep, tiktokStep } from "@grabberx/shared/lib/command";
import { classifyError, isFailedTry } from "@grabberx/shared/lib/parse-line";
import { clockTime, siteKey, siteName } from "@grabberx/shared/lib/request-site";
import type { ErrorKind, JobSpec, Settings } from "@grabberx/shared/lib/spec";
import { takesPosts, withContent } from "@grabberx/shared/lib/stories";
import { buildUpdateSpec, folderKey, holdsNoAccount } from "@/lib/update-spec";
import { captionNotesDir, markWhole, takeCaptionNotes, wholeAccounts } from "@/server/caption-index";
import { settleFolderSources } from "@/server/folder-site";
import { commandSettings } from "@/server/gallery-dl";
import { listAccounts } from "@/server/library";
import { findPageReader } from "@/server/page-reader";
import { FIRST_PAGE, POSTS_PER_PAGE, requestBudget } from "@/server/request-budget";
import type { RequestBudget } from "@/server/request-budget";
import { runQueue } from "@/server/run-queue";
import { startProcess } from "@/server/runner";
import type { ProcessHandle, StartProcess } from "@/server/runner";
import { globalSingleton } from "@/server/singleton";
import { getSettings, listRuns } from "@/server/store";
import { checkStore } from "@/server/update-check-store";

/**
 * **Get captions**: goes through every post of the accounts that were downloaded before captions were saved, and notes down
 * what the site says of each (ADR-53). It downloads nothing, and like a check for updates it must never see an account's own
 * archive: `--no-download` writes every new file into the archive it is given. An account read to its end isn't asked again.
 */

const LOOK_AGAIN_MS = 5_000;

interface FillDeps {
  startProcess: StartProcess;
  /** Something else uses the sign-in now, and goes first. */
  isBusy: () => boolean;
  budget: Pick<RequestBudget, "spend" | "limited" | "heldUntil">;
  pageReader: typeof findPageReader;
  sleepMs: number;
}

const DEFAULT_DEPS: FillDeps = {
  startProcess,
  isBusy: () => runQueue.list().length > 0 || checkStore.state.status === "checking",
  budget: requestBudget,
  pageReader: findPageReader,
  sleepMs: LOOK_AGAIN_MS,
};

/** All of the account's posts, however little its last download asked for. */
export function everyPost(spec: JobSpec): JobSpec {
  const { range: _range, abortAfterSkipped: _skips, sincePostId: _id, sinceTime: _time, parallel: _parallel, filesizeMin: _min, filesizeMax: _max, ...advanced } = spec.advanced;
  const { dateFrom: _from, dateTo: _to, postId: _post, ...rest } = spec;
  return withContent({ ...rest, simulate: false, advanced }, ["posts"]);
}

interface Work {
  folder: string;
  spec: JobSpec;
}

export class CaptionFiller {
  private readonly deps: FillDeps;
  private now: Omit<CaptionFill, "left"> = { running: false, done: 0, total: 0, failed: 0 };
  private job: Promise<void> | null = null;
  private stopping = false;
  private handle: ProcessHandle | null = null;
  private wake: (() => void) | null = null;

  constructor(deps: Partial<FillDeps> = {}) {
    this.deps = { ...DEFAULT_DEPS, ...deps };
  }

  async state(): Promise<CaptionFill> {
    const left = this.now.running ? Math.max(0, this.now.total - this.now.done) : (await this.work(await getSettings())).length;
    return { ...this.now, left };
  }

  start(): void {
    if (this.job) return;
    this.stopping = false;
    this.now = { running: true, done: 0, total: 0, failed: 0 };
    this.job = this.run()
      .catch((error: unknown) => console.error("grabberX: getting captions stopped.", error))
      .finally(() => {
        const { done, total, failed } = this.now;
        this.now = { running: false, done, total, failed, ...(this.stopping ? { stopped: true } : {}) };
        this.job = null;
      });
  }

  async stop(): Promise<void> {
    if (!this.job) return;
    this.stopping = true;
    this.wake?.();
    await this.handle?.stop();
    await this.job;
  }

  idle(): Promise<void> {
    return this.job ?? Promise.resolve();
  }

  private async work(settings: Settings): Promise<Work[]> {
    const [accounts, runs, whole] = await Promise.all([listAccounts(), listRuns(Number.MAX_SAFE_INTEGER), wholeAccounts()]);
    const paused = new Set(settings.pausedAccounts.map(folderKey));
    const here = accounts.filter((entry) => !entry.remote && !whole.has(folderKey(entry.folder)) && !paused.has(folderKey(entry.folder)));
    const sources = await settleFolderSources(settings.mediaRoot, here.map((entry) => entry.folder), runs, { save: false });
    return here.flatMap((entry) => {
      const from = sources.get(folderKey(entry.folder));
      if (holdsNoAccount(entry.folder, from)) return [];
      const built = buildUpdateSpec(entry.folder, entry, runs, settings, { from, unlimited: true });
      return built.ok && takesPosts(built.data.spec) ? [{ folder: entry.folder, spec: everyPost(built.data.spec) }] : [];
    });
  }

  private async run(): Promise<void> {
    const settings = await getSettings();
    const queue = await this.work(settings);
    this.now.total = queue.length;
    for (const { folder, spec } of queue) {
      if (!(await this.mayAsk(siteKey(spec)))) return;
      this.now.account = folder;
      const isWhole = await this.read(spec, settings).catch((error: unknown) => {
        console.warn(`grabberX: could not get the captions of ${folder}.`, error);
        return false;
      });
      if (this.stopping) return;
      if (isWhole) await markWhole(folder, true);
      else this.now.failed += 1;
      this.now.done += 1;
      delete this.now.account;
    }
  }

  /** Waits for downloads and for a site that limits requests. False once it was stopped. */
  private async mayAsk(site: string): Promise<boolean> {
    while (!this.stopping) {
      const until = await this.deps.budget.heldUntil(site);
      if (until === null && !this.deps.isBusy()) {
        delete this.now.waiting;
        return !this.stopping;
      }
      this.now.waiting = until === null ? "Waiting for the downloads." : `${siteName(site)} limits requests until ${clockTime(until)}.`;
      if (this.stopping) return false;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.deps.sleepMs);
        timer.unref?.();
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.wake = null;
    }
    return false;
  }

  /** Whether every post was read. What was read before a stop or an error is kept all the same. */
  private async read(spec: JobSpec, settings: Settings): Promise<boolean> {
    const scratch = await mkdtemp(join(tmpdir(), "grabberx-captions-"));
    // One name for each account: a folder's own can hold signs a file name of gallery-dl's gives a meaning.
    const name = `older-${process.pid}-${Date.now()}`;
    try {
      const reader = await this.deps.pageReader();
      let steps = checkSteps(spec, await commandSettings(settings), join(scratch, "archive.sqlite3"));
      if (reader) steps = steps.map((step) => (isTikTokStep(step) ? tiktokStep(step, spec, reader.extractors) : step));
      let isWhole = true;
      let readsPage = false;
      for (let index = 0; index < steps.length && !this.stopping; index += 1) {
        const errorKind = await this.runStep(captionStep(identityStep(steps[index]!, spec), captionNotesDir(), name).argv, spec, settings);
        if (errorKind === "unsupported" && reader && !readsPage) {
          readsPage = true;
          steps = steps.map((step) => pageStep(step, spec, reader));
          index -= 1;
          continue;
        }
        if (errorKind !== null) isWhole = false;
        if (errorKind === "auth" || errorKind === "notFound") break;
      }
      return isWhole && !this.stopping;
    } finally {
      await takeCaptionNotes(settings.mediaRoot, { name });
      await rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
    }
  }

  /** What went wrong, or null when the list was read to its end. gallery-dl waits out a limit by itself and goes on. */
  private async runStep(argv: string[], spec: JobSpec, settings: Settings): Promise<ErrorKind | null> {
    const site = siteKey(spec);
    let errorKind: ErrorKind | undefined;
    let files = 0;
    void this.deps.budget.spend(site, FIRST_PAGE);
    this.handle = this.deps.startProcess({
      exe: settings.galleryDlPath,
      argv,
      cwd: settings.mediaRoot,
      onRaw: () => {},
      onEvent: (event) => {
        if (event.t === "file") {
          files += 1;
          delete this.now.waiting;
          if (files % POSTS_PER_PAGE === 0) void this.deps.budget.spend(site, 1);
        } else if (event.t === "wait") {
          void this.deps.budget.limited(site, event.seconds);
          this.now.waiting = `${siteName(site)} limits requests. It continues by itself.`;
        } else if (event.t === "log" && event.level === "error" && !isFailedTry(event.line)) {
          errorKind = classifyError(event.line) ?? errorKind ?? "unknown";
        }
      },
    });
    if (this.stopping) await this.handle.stop();
    const { exitCode } = await this.handle.done;
    this.handle = null;
    delete this.now.waiting;
    return exitCode === 0 ? null : (errorKind ?? "unknown");
  }
}

export const captionFiller = globalSingleton("caption-filler", () => new CaptionFiller());

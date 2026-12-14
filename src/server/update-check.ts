import "server-only";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSteps } from "@grabberx/shared/lib/command";
import { coversWholeAccount, isAccountGoneLine } from "@/lib/account-gone";
import { classifyError } from "@/lib/parse-line";
import type { ErrorKind, JobSpec, LibraryEntry, Run, Settings } from "@grabberx/shared/lib/spec";
import { NEW_FILES_CAP } from "@/lib/update-check";
import type { CheckOutcome, CheckResult, UpdateCheckState } from "@/lib/update-check";
import { buildUpdateSpec, folderKey } from "@/lib/update-spec";
import { readArchiveTip } from "@/server/archive";
import { listAccounts } from "@/server/library";
import { resolveAccountDir } from "@/server/paths";
import { runQueue } from "@/server/run-queue";
import { startProcess } from "@/server/runner";
import type { ProcessHandle, StartProcess } from "@/server/runner";
import { globalSingleton } from "@/server/singleton";
import { getSettings, listRuns, setAccountPaused } from "@/server/store";
import { checkStore } from "@/server/update-check-store";

const ACCOUNT_TIMEOUT_MS = 3 * 60_000;

export interface CheckerDeps {
  startProcess: StartProcess;
  listAccounts: () => Promise<LibraryEntry[]>;
  listRuns: () => Promise<Run[]>;
  getSettings: () => Promise<Settings>;
  isActive: (folder: string) => boolean;
  pauseAccount: (folder: string) => Promise<unknown>;
}

const DEFAULT_DEPS: CheckerDeps = {
  startProcess,
  listAccounts,
  listRuns: () => listRuns(Number.MAX_SAFE_INTEGER),
  getSettings,
  isActive: (folder) => runQueue.findActive(folder) !== undefined,
  pauseAccount: (folder) => setAccountPaused(folder, true),
};

interface StepReport {
  newFiles: number;
  rateLimited: boolean;
  timedOut: boolean;
  failed: boolean;
  errorKind?: ErrorKind;
  gone?: boolean;
}

const REASONS: Partial<Record<ErrorKind, string>> = {
  auth: "The site asked you to sign in again.",
  notFound: "The account wasn't found.",
  rateLimit: "The site is limiting requests. Check again later.",
};

/** Asks each account's update command what it would download, one account at a time, and downloads nothing. */
export class UpdateChecker {
  private running: Promise<void> | null = null;
  private cancelled = false;
  private handle: ProcessHandle | null = null;

  constructor(private readonly deps: CheckerDeps = DEFAULT_DEPS) {}

  snapshot(): UpdateCheckState {
    return checkStore.state;
  }

  start(): UpdateCheckState {
    if (this.running) return checkStore.state;
    this.cancelled = false;
    checkStore.state = { status: "checking", total: 0, checked: 0, results: [] };
    this.running = this.run()
      .catch((error: unknown) => console.error("grabberX: the update check stopped.", error))
      .finally(() => {
        const { state } = checkStore;
        if (state.status === "checking") {
          const { total, checked, results } = state;
          checkStore.state = { status: "done", total, checked, results, cancelled: this.cancelled };
        }
        this.running = null;
      });
    return checkStore.state;
  }

  async cancel(): Promise<void> {
    if (!this.running) return;
    this.cancelled = true;
    await this.handle?.stop();
    await this.running;
  }

  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  private progress(patch: { total?: number; checked?: number; current?: string; add?: CheckResult }): void {
    const { state } = checkStore;
    if (state.status !== "checking") return;
    const { add, ...rest } = patch;
    checkStore.state = { ...state, ...rest, results: add ? [...state.results, add] : state.results };
  }

  private async run(): Promise<void> {
    const [settings, accounts, runs] = await Promise.all([
      this.deps.getSettings(),
      this.deps.listAccounts(),
      this.deps.listRuns(),
    ]);
    const paused = new Set(settings.pausedAccounts.map(folderKey));
    const entries = accounts.filter((a) => !a.remote && !paused.has(folderKey(a.folder))).sort((a, b) => a.folder.localeCompare(b.folder));
    this.progress({ total: entries.length });

    const limitedSites = new Set<string>();
    for (const [index, entry] of entries.entries()) {
      if (this.cancelled) return;
      const { folder } = entry;
      this.progress({ current: folder });
      const outcome = await this.checkAccount(entry, runs, settings, limitedSites).catch((error: unknown) => {
        console.warn(`grabberX: could not check ${folder}.`, error);
        return { state: "unknown", reason: "The check didn't finish." } as const;
      });
      // A cancelled account was only half read, and one that started downloading meanwhile is no longer stale.
      if (this.cancelled) return;
      this.progress({
        checked: index + 1,
        ...(this.deps.isActive(folder) ? {} : { add: { folder, ...outcome } }),
      });
    }
  }

  private async checkAccount(
    entry: LibraryEntry,
    runs: Run[],
    settings: Settings,
    limitedSites: Set<string>,
  ): Promise<CheckOutcome> {
    if (this.deps.isActive(entry.folder)) return { state: "unknown", reason: "It's downloading right now." };

    const archiveTip = await readArchiveTip(settings.mediaRoot, entry.folder);
    const built = buildUpdateSpec(entry.folder, entry, runs, settings, { archiveTip });
    if (!built.ok) return { state: "unknown", reason: built.error };
    const { spec } = built.data;
    if (limitedSites.has(siteKey(spec))) return { state: "unknown", reason: REASONS.rateLimit! };

    const scratch = await mkdtemp(join(tmpdir(), "grabberx-check-"));
    try {
      const archiveCopy = join(scratch, "archive.sqlite3");
      await copyFile(join(resolveAccountDir(settings.mediaRoot, entry.folder), "archive.sqlite3"), archiveCopy).catch(
        (error: NodeJS.ErrnoException) => {
          // No archive yet: gallery-dl starts an empty one in the scratch folder.
          if (error.code !== "ENOENT") throw error;
        },
      );

      let newFiles = 0;
      for (const step of checkSteps(spec, settings, archiveCopy)) {
        const report = await this.runStep(step.argv, spec, settings, NEW_FILES_CAP - newFiles);
        newFiles += report.newFiles;
        if (report.rateLimited) limitedSites.add(siteKey(spec));
        const incomplete = report.rateLimited || report.timedOut || report.failed;
        if (newFiles >= NEW_FILES_CAP || (incomplete && newFiles > 0)) return { state: "stale", newFiles, more: true };
        if (report.rateLimited) return { state: "unknown", reason: REASONS.rateLimit! };
        if (report.timedOut) return { state: "unknown", reason: "The site took too long to answer." };
        if (report.failed && report.gone && newFiles === 0 && report.errorKind !== "auth" && coversWholeAccount(spec)) {
          await this.deps.pauseAccount(entry.folder);
          return { state: "unknown", reason: "The account is gone or was taken down. Its updates are now paused." };
        }
        if (report.failed) {
          return { state: "unknown", reason: REASONS[report.errorKind ?? "unknown"] ?? "The check didn't finish." };
        }
        if (this.cancelled) break;
      }
      return newFiles > 0 ? { state: "stale", newFiles, more: false } : { state: "current" };
    } finally {
      await rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
    }
  }

  private async runStep(argv: string[], spec: JobSpec, settings: Settings, room: number): Promise<StepReport> {
    const report: StepReport = { newFiles: 0, rateLimited: false, timedOut: false, failed: false };
    let stopped = false;
    let handle: ProcessHandle | undefined;
    const stop = (): void => {
      stopped = true;
      void handle?.stop();
    };
    handle = this.deps.startProcess({
      exe: settings.galleryDlPath,
      argv,
      cwd: settings.mediaRoot,
      onRaw: () => {},
      onEvent: (event) => {
        if (stopped) return;
        if (event.t === "file" && event.kind === "saved") {
          report.newFiles += 1;
          if (report.newFiles >= room) stop();
        } else if (event.t === "wait") {
          report.rateLimited = true;
          stop();
        } else if (event.t === "log" && event.level === "error") {
          report.errorKind = classifyError(event.line) ?? report.errorKind;
          report.gone ||= isAccountGoneLine(event.line, spec);
        }
      },
    });
    this.handle = handle;
    const timer = setTimeout(() => {
      report.timedOut = true;
      stop();
    }, ACCOUNT_TIMEOUT_MS);
    timer.unref?.();

    const result = await handle.done;
    clearTimeout(timer);
    this.handle = null;
    report.rateLimited ||= report.errorKind === "rateLimit";
    report.failed = !stopped && result.exitCode !== 0;
    return report;
  }
}

function siteKey(spec: Pick<JobSpec, "site" | "account">): string {
  if (spec.site !== "url") return spec.site;
  return URL.canParse(spec.account) ? new URL(spec.account).hostname : spec.account;
}

export const updateChecker = globalSingleton("update-checker", () => new UpdateChecker());

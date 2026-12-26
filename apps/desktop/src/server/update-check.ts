import "server-only";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canAskById, identityStep, stepById } from "@grabberx/shared/lib/account-id";
import { browsedStep, checkSteps, isTikTokStep, pageStep, tiktokStep } from "@grabberx/shared/lib/command";
import { coversWholeAccount, isAccountGoneLine } from "@/lib/account-gone";
import { classifyError, isFailedTry, needsBrowser } from "@grabberx/shared/lib/parse-line";
import type { ErrorKind, JobSpec, LibraryEntry, Run, Settings } from "@grabberx/shared/lib/spec";
import { NEW_FILES_CAP } from "@/lib/update-check";
import type { CheckOutcome, CheckResult, UnknownKind, UpdateCheckState } from "@/lib/update-check";
import { clockTime, siteKey, siteName } from "@grabberx/shared/lib/request-site";
import { newOnList } from "@/lib/x-list";
import type { ListSweep } from "@/lib/x-list";
import { siteDef } from "@grabberx/shared/lib/sites";
import { isStory, storiesOf, takesPosts } from "@grabberx/shared/lib/stories";
import { buildUpdateSpec, folderKey, holdsNoAccount, runsForFolder } from "@/lib/update-spec";
import { readArchiveTip } from "@/server/archive";
import { changeCheckHistory, checkedOf, lookedAt, readCheckHistory } from "@/server/check-history";
import type { AccountCheck, PendingCheck } from "@/server/check-history";
import { browser } from "@/server/browse-page";
import type { BrowsedPage, BrowsePage } from "@/server/browse-page";
import { settleFolderSources } from "@/server/folder-site";
import { commandSettings } from "@/server/gallery-dl";
import { listAccounts } from "@/server/library";
import { findPageReader } from "@/server/page-reader";
import { resolveAccountDir } from "@/server/paths";
import { FIRST_PAGE, POSTS_PER_PAGE, requestBudget } from "@/server/request-budget";
import type { RequestBudget } from "@/server/request-budget";
import { runQueue } from "@/server/run-queue";
import { startProcess } from "@/server/runner";
import type { ProcessHandle, StartProcess } from "@/server/runner";
import { isDue, MIN_SCALE, scoreOf } from "@/lib/update-pace";
import { mapLimit } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { getSettings, listRuns, setAccountPaused } from "@/server/store";
import { checkStore, noteResult, waitingOf } from "@/server/update-check-store";
import { wantedOf } from "@/server/update-priority";
import { sweepList } from "@/server/x-list";

const ACCOUNT_TIMEOUT_MS = 3 * 60_000;
/** An opened account that couldn't be checked is not tried again on every visit. */
const GLANCE_EVERY_MS = 60 * 60_000;
/** A site that said no this often in one check is left for the next one. */
const LIMITS_PER_SITE = 3;
/** A longer wait than this is not worth keeping the check open for. */
const LONGEST_WAIT_MS = 60 * 60_000;
/** A check cut off by closing the app goes on after this start only if it is this recent. */
const RESUME_WITHIN_MS = 12 * 60 * 60_000;
/** How far back a List is read for accounts that were up to date that long ago. */
const LIST_BACK_MS = 3 * 24 * 60 * 60_000;

export interface CheckerDeps {
  startProcess: StartProcess;
  listAccounts: () => Promise<LibraryEntry[]>;
  listRuns: () => Promise<Run[]>;
  getSettings: () => Promise<Settings>;
  isActive: (folder: string) => boolean;
  /** Anything is downloading: it uses the same sign-in. */
  isBusy?: () => boolean;
  pauseAccount: (folder: string) => Promise<unknown>;
  budget?: Pick<RequestBudget, "spend" | "limited" | "heldUntil">;
  pageReader?: typeof findPageReader;
  browser?: typeof browser;
  now?: () => number;
  /** Resolves after `ms`, or at once when the signal aborts. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const sleepFor = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    signal.addEventListener("abort", done, { once: true });
  });

/** An account waiting for its turn. */
interface Waiting {
  entry: LibraryEntry;
  site: string;
  known: AccountCheck;
  score: number;
}

const DEFAULT_DEPS: CheckerDeps = {
  startProcess,
  listAccounts,
  listRuns: () => listRuns(Number.MAX_SAFE_INTEGER),
  getSettings,
  isActive: (folder) => runQueue.findActive(folder) !== undefined,
  isBusy: () => runQueue.list().length > 0,
  pauseAccount: (folder) => setAccountPaused(folder, true),
};

interface StepReport {
  newFiles: number;
  rateLimited: boolean;
  /** How long the site asked for, when it said. */
  waitSeconds?: number;
  timedOut: boolean;
  failed: boolean;
  /** It named something it couldn't read, however it ended. */
  hadError: boolean;
  errorKind?: ErrorKind;
  needsBrowser?: boolean;
  gone?: boolean;
}

const REASONS: Partial<Record<ErrorKind, string>> = {
  auth: "The site asked you to sign in again.",
  notFound: "The account wasn't found.",
  rateLimit: "The site is limiting requests. Check again later.",
  unsupported: "No photos or videos were found on the page.",
  browserCheck: "The site checks for a real person. Download it once to pass the check.",
  otherAccount: "This username is another account's now.",
};

const KINDS: Partial<Record<ErrorKind, UnknownKind>> = {
  auth: "auth",
  notFound: "notFound",
  rateLimit: "rateLimit",
  unsupported: "unsupported",
  browserCheck: "browserCheck",
};

/** The site said no before it answered: the account keeps its place and is asked again later. */
const LIMITED = Symbol("limited");

/**
 * Asks each account's update command what it would download, one account at a time, and downloads nothing. The
 * accounts most worth asking go first (`lib/update-pace.ts`), so a site that limits requests leaves out the others, and
 * a site is left alone while its budget is used up.
 */
export class UpdateChecker {
  private running: Promise<void> | null = null;
  /** The check of one account that was just opened. */
  private glance: Promise<void> | null = null;
  private readonly glancedAt = new Map<string, number>();
  private cancelled = false;
  private abort = new AbortController();
  private handle: ProcessHandle | null = null;
  private readonly deps: Required<CheckerDeps>;

  constructor(deps: CheckerDeps = DEFAULT_DEPS) {
    this.deps = { budget: requestBudget, pageReader: findPageReader, browser, now: Date.now, sleep: sleepFor, isBusy: () => false, ...deps };
  }

  snapshot(): UpdateCheckState {
    return checkStore.state;
  }

  /**
   * The snapshot without accounts that have left the library since, deleted here or in Explorer. The results themselves
   * stay: a drive that can't be read for a moment lists no accounts either, and they must be back when it is.
   */
  async present(): Promise<UpdateCheckState> {
    const listed = await this.deps.listAccounts().catch(() => null);
    const { state } = checkStore;
    if (!listed || state.status === "idle") return state;
    const here = new Set(listed.map((entry) => folderKey(entry.folder)));
    return { ...state, results: state.results.filter((result) => here.has(folderKey(result.folder))) };
  }

  start(): UpdateCheckState {
    return this.begin();
  }

  /** Asks again about these accounts alone, also a paused one, and keeps what is known of the others. */
  recheck(folders: readonly string[]): UpdateCheckState {
    if (this.running || folders.length === 0) return checkStore.state;
    const { state } = checkStore;
    return this.begin({ startedAt: this.deps.now(), total: folders.length, folders: [...folders], results: state.status === "idle" ? [] : state.results, done: 0, chosen: true });
  }

  /** Shows what the last check found, and goes on with one that closing the app cut off. */
  async resume(): Promise<void> {
    const { pending, last } = await readCheckHistory();
    if (last && checkStore.state.status === "idle") {
      const [runs, accounts] = await Promise.all([this.deps.listRuns(), this.deps.listAccounts()]);
      // A download since then makes the account's answer old, as `dropCheckResult` does while the app is open. It is
      // seen in the archive too, for a run that was cleared from the history.
      const savedAt = new Map(accounts.map((entry) => [folderKey(entry.folder), Date.parse(entry.lastRunAt ?? "")]));
      const isOld = (folder: string) =>
        (savedAt.get(folderKey(folder)) ?? 0) > last.at ||
        runsForFolder(folder, runs).some((run) => !run.spec.simulate && Date.parse(run.endedAt ?? run.startedAt ?? "") > last.at);
      const results = last.results.filter(({ folder }) => !isOld(folder));
      if (checkStore.state.status === "idle") {
        checkStore.state = { status: "done", ...last, results };
        results.forEach(noteResult);
      }
    }
    if (pending && pending.folders.length > 0 && this.deps.now() - pending.startedAt < RESUME_WITHIN_MS) this.begin(pending);
  }

  /**
   * An opened account is asked by itself when its last check is old for it, and only while nothing else needs the site.
   * The page shows what it finds; nothing is downloaded.
   */
  async checkOpened(folder: string): Promise<void> {
    const key = folderKey(folder);
    const now = this.deps.now();
    if (this.running || this.glance || this.deps.isBusy() || waitingOf(folder)) return;
    if (now - (this.glancedAt.get(key) ?? -Infinity) < GLANCE_EVERY_MS) return;
    this.glancedAt.set(key, now);
    this.cancelled = false;
    this.glance = this.glanceAt(folder, now)
      .catch((error: unknown) => console.warn(`grabberX: could not check ${folder}.`, error))
      .finally(() => {
        this.glance = null;
      });
    await this.glance;
  }

  private async glanceAt(folder: string, now: number): Promise<void> {
    const key = folderKey(folder);
    const [settings, accounts, runs, history] = await Promise.all([
      this.deps.getSettings(),
      this.deps.listAccounts(),
      this.deps.listRuns(),
      readCheckHistory(),
    ]);
    const entry = accounts.find((account) => !account.remote && folderKey(account.folder) === key);
    if (!entry || settings.pausedAccounts.some((paused) => folderKey(paused) === key)) return;
    const known = checkedOf(history, entry.folder, runs);
    const { wanted } = await wantedOf(settings.mediaRoot, entry.folder, history, now);
    const from = (await settleFolderSources(settings.mediaRoot, [entry.folder], runs)).get(key);
    const built = buildUpdateSpec(entry.folder, entry, runs, settings, { from });
    if (!built.ok || !isDue(lookedAt(known, built.data.spec), wanted, MIN_SCALE, now)) return;
    const site = siteKey(built.data.spec);
    if ((await this.deps.budget.heldUntil(site)) !== null) return;
    const outcome = await this.checkAccount({ entry, site, known, score: 0 }, runs, settings, null, new Map());
    if (outcome !== LIMITED && !this.cancelled && !this.deps.isActive(folder)) noteResult({ folder: entry.folder, ...outcome });
  }

  private begin(pending?: PendingCheck): UpdateCheckState {
    if (this.running) return checkStore.state;
    this.cancelled = false;
    this.abort = new AbortController();
    const results = pending?.results ?? [];
    checkStore.state = { status: "checking", total: pending?.total ?? 0, checked: pending?.done ?? results.length, results };
    this.running = this.run(pending)
      .catch((error: unknown) => console.error("grabberX: the update check stopped.", error))
      .finally(() => {
        const { state } = checkStore;
        if (state.status === "checking") {
          const { total, checked, results } = state;
          checkStore.state = { status: "done", total, checked, results, cancelled: this.cancelled, at: this.deps.now() };
        }
        this.running = null;
        void this.saveLast();
      });
    return checkStore.state;
  }

  /** Queued behind the other changes to the file, so `changeCheckHistory` after it sees it. */
  private saveLast(): Promise<void> {
    return changeCheckHistory((history) => {
      const { state } = checkStore;
      if (state.status !== "done" || state.at === undefined) return;
      const { status: _status, at, ...found } = state;
      history.last = { ...found, at };
    });
  }

  async cancel(): Promise<void> {
    if (!this.running) return;
    this.cancelled = true;
    this.abort.abort();
    await this.handle?.stop();
    await this.running;
    await changeCheckHistory((history) => {
      delete history.pending;
    });
  }

  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  private progress(patch: {
    total?: number;
    checked?: number;
    current?: string;
    waiting?: { site: string; until: string };
    add?: CheckResult;
  }): void {
    const { state } = checkStore;
    if (state.status !== "checking") return;
    const { add, ...rest } = patch;
    if (add) noteResult(add);
    const others = add ? state.results.filter((result) => folderKey(result.folder) !== folderKey(add.folder)) : state.results;
    checkStore.state = { ...state, ...rest, results: add ? [...others, add] : others };
  }

  private async run(pending?: PendingCheck): Promise<void> {
    // One at a time on the site, as everywhere.
    await this.glance;
    const [settings, accounts, runs, history] = await Promise.all([
      this.deps.getSettings(),
      this.deps.listAccounts(),
      this.deps.listRuns(),
      readCheckHistory(),
    ]);
    const left = pending ? new Set(pending.folders.map(folderKey)) : null;
    const now = this.deps.now();
    const here = accounts.filter((a) => !a.remote && (left === null || left.has(folderKey(a.folder))));
    // Read first: it can take back a pause that was a mistake.
    const sources = await settleFolderSources(settings.mediaRoot, here.map((entry) => entry.folder), runs);
    const paused = new Set((await this.deps.getSettings()).pausedAccounts.map(folderKey));
    const asked = here.filter((a) => pending?.chosen || !paused.has(folderKey(a.folder)));
    const accountsHere = asked.filter((entry) => !holdsNoAccount(entry.folder, sources.get(folderKey(entry.folder))));
    const queue = await mapLimit(accountsHere, 8, async (entry): Promise<Waiting> => {
      const from = sources.get(folderKey(entry.folder));
      const built = buildUpdateSpec(entry.folder, entry, runs, settings, { from });
      const known = checkedOf(history, entry.folder, runs);
      const { wanted } = await wantedOf(settings.mediaRoot, entry.folder, history, now);
      return { entry, site: built.ok ? siteKey(built.data.spec) : "", known, score: scoreOf(built.ok ? lookedAt(known, built.data.spec) : known.checkedAt, wanted, now) };
    });
    queue.sort((a, b) => Number(b.score > a.score) - Number(a.score > b.score) || a.entry.folder.localeCompare(b.entry.folder));
    const before = pending ? (pending.done ?? pending.results.length) : 0;
    const total = before + queue.length;
    const startedAt = pending?.startedAt ?? this.deps.now();
    this.progress({ total });

    const sweep = await this.sweep(queue, settings);
    const limits = new Map<string, number>();
    while (queue.length > 0 && !this.cancelled) {
      const next = await this.nextFree(queue, limits);
      if (next === "wait") continue;
      const at = queue.indexOf(next);
      const { folder } = next.entry;
      this.progress({ current: folder, waiting: undefined });
      const outcome = await this.checkAccount(next, runs, settings, sweep, limits).catch((error: unknown) => {
        console.warn(`grabberX: could not check ${folder}.`, error);
        return { state: "unknown", kind: "other", reason: "The check didn't finish." } as const;
      });
      // A cancelled account was only half read, and one that started downloading meanwhile is no longer stale.
      if (this.cancelled) return;
      if (outcome === LIMITED) continue;
      queue.splice(at, 1);
      this.progress({
        checked: total - queue.length,
        ...(this.deps.isActive(folder) ? {} : { add: { folder, ...outcome } }),
      });
      await changeCheckHistory((saved) => {
        const { state } = checkStore;
        if (queue.length === 0) delete saved.pending;
        else saved.pending = { startedAt, ...(pending?.chosen ? { chosen: true } : {}), total, folders: queue.map(({ entry }) => entry.folder), done: total - queue.length, results: state.status === "idle" ? [] : state.results };
      });
    }
  }

  /** The first account in line whose site may be asked. With none, waits for the first site that may, and says so. */
  private async nextFree(queue: readonly Waiting[], limits: ReadonlyMap<string, number>): Promise<Waiting | "wait"> {
    let first: { site: string; until: number } | null = null;
    const held = new Map<string, number | null>();
    for (const waiting of queue) {
      const { site } = waiting;
      if (!held.has(site)) held.set(site, await this.deps.budget.heldUntil(site));
      const until = held.get(site);
      // A site that is not worth waiting for is handed out too: checkAccount answers for it without a request.
      if (!until || (limits.get(site) ?? 0) >= LIMITS_PER_SITE || until - this.deps.now() > LONGEST_WAIT_MS) return waiting;
      if (!first || until < first.until) first = { site, until };
    }
    this.progress({ current: undefined, waiting: { site: siteName(first!.site), until: clockTime(first!.until) } });
    await this.deps.sleep(first!.until - this.deps.now(), this.abort.signal);
    return "wait";
  }

  /** What the X List shows, when one is set up and at least two accounts could be answered from it. */
  private async sweep(queue: readonly Waiting[], settings: Settings): Promise<ListSweep | null> {
    const onX = queue.filter(({ site }) => site === "x");
    if (!settings.xList || onX.length < 2) return null;
    const now = this.deps.now();
    const recent = onX.flatMap(({ known }) => (known.checkedAt && now - known.checkedAt < LIST_BACK_MS ? [known.checkedAt] : []));
    const since = recent.length > 0 ? Math.min(...recent) : now - LIST_BACK_MS;
    return sweepList(this.deps, settings, since, this.abort.signal).catch((error: unknown) => {
      console.warn("grabberX: could not read the X List.", error);
      return null;
    });
  }

  private async checkAccount(
    { entry, site, known }: Waiting,
    runs: Run[],
    settings: Settings,
    sweep: ListSweep | null,
    limits: Map<string, number>,
  ): Promise<CheckOutcome | typeof LIMITED> {
    if (this.deps.isActive(entry.folder)) return { state: "unknown", kind: "busy", reason: "It's downloading right now." };

    const { budget, now } = this.deps;
    const archiveTip = await readArchiveTip(settings.mediaRoot, entry.folder);
    const from = (await settleFolderSources(settings.mediaRoot, [entry.folder], runs)).get(folderKey(entry.folder));
    const built = buildUpdateSpec(entry.folder, entry, runs, settings, { archiveTip, from });
    if (!built.ok) return { state: "unknown", kind: from?.source?.account === undefined ? "noSite" : "other", reason: built.error };
    const { spec } = built.data;
    const unknown = (kind: UnknownKind, reason: string): CheckOutcome => ({ state: "unknown", kind, reason, page: siteDef(spec.site).urlFor(spec.account) });

    const listed = sweep && newOnList(sweep, { spec, ...known }, now());
    if (listed) return { state: "stale", newFiles: Math.min(listed, NEW_FILES_CAP), more: listed >= NEW_FILES_CAP };
    if (listed === 0) {
      await this.remember(entry.folder, { checkedAt: now() });
      return { state: "current" };
    }
    if ((await budget.heldUntil(site)) !== null) return unknown("rateLimit", REASONS.rateLimit!);

    let browsed: BrowsedPage | "check" | "failed" | null = null;
    const scratch = await mkdtemp(join(tmpdir(), "grabberx-check-"));
    try {
      const archiveCopy = join(scratch, "archive.sqlite3");
      await copyFile(join(resolveAccountDir(settings.mediaRoot, entry.folder), "archive.sqlite3"), archiveCopy).catch(
        (error: NodeJS.ErrnoException) => {
          // No archive yet: gallery-dl starts an empty one in the scratch folder.
          if (error.code !== "ENOENT") throw error;
        },
      );

      const startedAt = now();
      let storiesRead = true;
      let newFiles = 0;
      const planned = checkSteps(spec, await commandSettings(settings), archiveCopy);
      const own = planned.some(isTikTokStep) ? await this.deps.pageReader() : null;
      let steps = own ? planned.map((step) => (isTikTokStep(step) ? tiktokStep(step, entry.folder, own.extractors) : step)) : planned;
      let readsPage = false;
      let byId = false;
      for (let index = 0; index < steps.length; index += 1) {
        const report = await this.runStep(identityStep(steps[index]!, spec).argv, spec, settings, NEW_FILES_CAP - newFiles);
        if (report.failed && report.errorKind === "unsupported" && !readsPage && !this.cancelled) {
          readsPage = true;
          const reader = await this.deps.pageReader();
          if (reader) {
            steps = steps.map((step) => pageStep(step, spec, { ...reader, browser: this.deps.browser() !== null }));
            index -= 1;
            continue;
          }
        }
        // A new username: the update finds the account by its number too, and keeps the new name.
        if (report.failed && !byId && newFiles + report.newFiles === 0 && (report.errorKind === "notFound" || report.errorKind === "otherAccount") && canAskById(spec) && !this.cancelled) {
          byId = true;
          steps = steps.map((step) => stepById(step, spec));
          index -= 1;
          continue;
        }
        const browse: BrowsePage | null = report.failed && report.needsBrowser && !browsed && !this.cancelled ? this.deps.browser() : null;
        if (browse) {
          const page = (browsed = await browse(spec.account, { signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(ACCOUNT_TIMEOUT_MS)]) }));
          if (typeof page !== "string") {
            steps = steps.map((step) => browsedStep(step, page.file));
            index -= 1;
            continue;
          }
          if (page === "check") report.errorKind = "browserCheck";
        }
        newFiles += report.newFiles;
        // As in a download: stories that can't be read keep nothing from the posts.
        const story = isStory(steps[index]!.label);
        // TikTok's stories: gallery-dl says what it couldn't read and ends as if all was well.
        report.failed ||= story && report.hadError;
        if (story && report.failed) storiesRead = false;
        const soft = story && takesPosts(spec) && report.failed && report.errorKind !== "rateLimit";
        await budget.spend(site, FIRST_PAGE + Math.floor(report.newFiles / POSTS_PER_PAGE));
        if (report.rateLimited) {
          await budget.limited(site, report.waitSeconds);
          limits.set(site, (limits.get(site) ?? 0) + 1);
        }
        const incomplete = report.rateLimited || report.timedOut || report.failed;
        if (soft && newFiles < NEW_FILES_CAP) continue;
        if (newFiles >= NEW_FILES_CAP || (incomplete && newFiles > 0)) return { state: "stale", newFiles, more: true };
        if (report.rateLimited) return (limits.get(site) ?? 0) < LIMITS_PER_SITE ? LIMITED : unknown("rateLimit", REASONS.rateLimit!);
        if (report.timedOut) return unknown("timeout", "The site took too long to answer.");
        if (report.failed && report.gone && newFiles === 0 && report.errorKind !== "auth" && coversWholeAccount(spec)) {
          await this.deps.pauseAccount(entry.folder);
          return unknown("gone", "The account is gone or was taken down. Its updates are now paused.");
        }
        if (report.failed) {
          const kind = report.errorKind ?? "unknown";
          return unknown(KINDS[kind] ?? "other", REASONS[kind] ?? "The check didn't finish.");
        }
        if (this.cancelled) break;
      }
      if (newFiles > 0) return { state: "stale", newFiles, more: false };
      if (!this.cancelled) {
        await this.remember(entry.folder, {
          ...(takesPosts(spec) ? { checkedAt: now(), directAt: now() } : {}),
          ...(storiesOf(spec).includes("stories") ? { storiesTriedAt: startedAt, ...(storiesRead ? { storiesAt: startedAt } : {}) } : {}),
          ...(storiesOf(spec).includes("highlights") && storiesRead ? { highlightsAt: startedAt } : {}),
        });
      }
      return { state: "current" };
    } finally {
      if (browsed && typeof browsed !== "string") await browsed.remove();
      await rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
    }
  }

  private remember(folder: string, check: AccountCheck): Promise<void> {
    return changeCheckHistory((history) => {
      const key = folderKey(folder);
      history.accounts[key] = { ...history.accounts[key], ...check };
    });
  }

  private async runStep(argv: string[], spec: JobSpec, settings: Settings, room: number): Promise<StepReport> {
    const report: StepReport = { newFiles: 0, rateLimited: false, timedOut: false, failed: false, hadError: false };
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
          report.waitSeconds = event.seconds;
          stop();
        } else if (event.t === "log" && event.level === "error") {
          report.hadError ||= !isFailedTry(event.line);
          report.errorKind = classifyError(event.line) ?? report.errorKind;
          report.needsBrowser ||= needsBrowser(event.line);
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

export const updateChecker = globalSingleton("update-checker", () => new UpdateChecker());

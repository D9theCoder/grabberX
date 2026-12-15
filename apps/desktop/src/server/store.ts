import "server-only";
import { appendFile, mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { DEFAULT_SCHEDULE, MAX_INTERVAL_HOURS, MIN_INTERVAL_HOURS, type ScheduleState } from "@grabberx/shared/lib/schedule";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import type { Run, Settings } from "@grabberx/shared/lib/spec";
import { compareRunIds } from "@/lib/run-order";
import { devRoot } from "@/server/dev-root";
import { envAppDir, envGalleryDl, envHome, envMediaRoot, isPackaged } from "@/server/env";
import { retryTransient } from "@/server/fs-retry";
import { fileStamp, isSettled } from "@/server/fs-stamp";
import { listIdOf } from "@/lib/x-list";
import { assertSafeMediaRoot, isDeviceName, isValidFolderName } from "@/server/paths";
import { serial } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { notifySyncChange } from "@/server/sync-bus";

/** A History page never needs more of a log than this, and a run can write many megabytes. */
const LOG_TAIL_BYTES = 512 * 1024;

const RUN_STATUSES = ["queued", "running", "stopping", "done", "failed", "stopped", "interrupted"];

const layoutSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("byType") }),
  z.object({ kind: z.literal("byTypeYear") }),
  z.object({ kind: z.literal("byMonth") }),
  z.object({ kind: z.literal("flat") }),
  z.object({ kind: z.literal("custom"), template: z.array(z.string()).min(1) }),
]);

const frequencySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("daily"), time: z.string().trim().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, "Enter a time like 03:00.") }),
  z.object({
    kind: z.literal("everyHours"),
    hours: z
      .number()
      .int("Enter whole hours.")
      .min(MIN_INTERVAL_HOURS, "Run at least every hour.")
      .max(MAX_INTERVAL_HOURS, "Run at most every 168 hours."),
  }),
]);

const settingsShape = z.object({
  galleryDlPath: z.string().trim().min(1, "Enter the path to gallery-dl."),
  mediaRoot: z.string().trim().min(1, "Enter the media folder."),
  cookies: z.object({ browser: z.enum(["firefox", "chrome", "edge", "none"]), profile: z.string().trim().min(1).optional() }),
  defaultMedia: z.enum(["images", "videos", "all"]),
  defaultLayout: layoutSchema,
  historyRetention: z.number().int().min(10, "History keeps at least 10 runs.").max(2000, "History keeps at most 2000 runs."),
  concurrency: z.number().int().min(1, "Run one account at a time or more.").max(3, "At most three runs at a time."),
  schedule: z.object({ enabled: z.boolean(), frequency: frequencySchema }),
  pausedAccounts: z.array(z.string().trim().min(1, "Choose an account.").max(64, "That folder name is too long.")).max(1000, "That is too many paused accounts."),
  closeToTray: z.boolean(),
  groupPosts: z.boolean(),
  skipQuietAccounts: z.boolean(),
  removeEmptyAccounts: z.boolean(),
  xList: z
    .string()
    .transform((value, context) => {
      const id = listIdOf(value);
      if (id === null) context.addIssue("Paste a List's address, like x.com/i/lists/1234567890.");
      return id ?? z.NEVER;
    }),
  thumbCacheMB: z.number().int("Enter whole megabytes.").min(256, "Keep at least 256 MB.").max(20_480, "Keep at most 20,480 MB."),
  minFreeGB: z.number().min(0, "Enter 0 to turn this off.").max(1000, "Keep at most 1,000 GB free."),
});

const settingsPatchSchema = settingsShape.partial().strict();
const settingsFileSchema = settingsShape.partial();

const RUN_ID = /^[0-9A-Za-z_.-]{1,160}$/;

export function isValidRunId(id: string): boolean {
  // "runs/con.json" would open the CON device on Windows; no id the app allocates looks like this.
  return RUN_ID.test(id) && !isDeviceName(id) && !id.includes("..");
}

function assertRunId(id: string): void {
  if (!isValidRunId(id)) throw new Error(`"${id}" is not a valid run id.`);
}

export function gatherHome(): string {
  // The app only runs locally via `next start`; there is no deployment bundle for the tracer to size.
  return resolve(/*turbopackIgnore: true*/ envHome() ?? join(/*turbopackIgnore: true*/ devRoot(), ".gather"));
}

const stateFile = (name: string) => join(gatherHome(), name);
const runsDir = () => stateFile("runs");
const settingsFile = () => stateFile("settings.json");
const runFile = (id: string) => join(runsDir(), `${id}.json`);
const logFile = (id: string) => join(runsDir(), `${id}.log`);

let tempCounter = 0;

export async function writeAtomic(file: string, data: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${++tempCounter}.tmp`;
  try {
    await writeFile(temp, data, "utf8");
    await retryTransient(() => rename(temp, file));
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

/** A JSON file written whole, indented, with the trailing newline. */
export function writeJson(file: string, value: unknown): Promise<void> {
  return writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** What a JSON file holds, or undefined when it is missing or unreadable. */
export async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

/** False until the first settings save, so the UI can send a new user to the setup screen. */
export async function isConfigured(): Promise<boolean> {
  const info = await stat(settingsFile()).catch(() => null);
  return info?.isFile() ?? false;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Whether this process may treat the runs on disk as its own. Another live process (a second server, a
 * build collecting page data) that imports the queue must not mark a running download as interrupted or
 * sweep its files, so the first process records its pid and later ones leave the records alone. A stale
 * pid (crash, reboot) is recognised by the process being gone.
 */
export async function claimQueueLock(): Promise<boolean> {
  const file = stateFile("queue.lock");
  const owner = Number((await readFile(file, "utf8").catch(() => "")).trim());
  if (Number.isInteger(owner) && owner > 0 && owner !== process.pid && isProcessAlive(owner)) return false;
  await writeAtomic(file, `${process.pid}\n`).catch(() => {});
  return true;
}

function defaults(): Settings {
  return {
    galleryDlPath: envGalleryDl() ?? "C:\\tools\\gallery-dl.exe",
    mediaRoot: envMediaRoot() ?? devRoot(),
    cookies: { browser: "firefox" },
    defaultMedia: "all",
    defaultLayout: { kind: "byType" },
    historyRetention: 200,
    concurrency: 1,
    // A copy, so a caller that changes the returned settings cannot change the constant.
    schedule: { ...DEFAULT_SCHEDULE, frequency: { ...DEFAULT_SCHEDULE.frequency } },
    pausedAccounts: [],
    closeToTray: true,
    groupPosts: true,
    skipQuietAccounts: true,
    removeEmptyAccounts: false,
    xList: "",
    thumbCacheMB: 1024,
    minFreeGB: 2,
  };
}

const firstIssue = (error: z.ZodError) => error.issues[0]?.message ?? "That value isn't valid.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

let warnedAboutSettings = false;

function warnAboutSettings(reason: string): void {
  if (warnedAboutSettings) return;
  warnedAboutSettings = true;
  console.warn(`grabberX: ignoring unreadable settings (${reason}).`);
}

// Every media request asks for the settings, so the parsed file is kept until it changes. Next can load this
// module in more than one chunk.
const settingsCache = () => globalSingleton("settings", () => ({ entry: null as { stamp: string; saved: Partial<Settings> } | null }));

function salvageSettings(json: unknown): Partial<Settings> {
  if (!isRecord(json)) return {};
  const valid = Object.entries(settingsShape.shape).flatMap(([key, schema]) => {
    const result = schema.safeParse(json[key]);
    return result.success ? [[key, result.data] as const] : [];
  });
  return settingsFileSchema.parse(Object.fromEntries(valid));
}

/** What the settings file holds, or null when there is nothing usable in it. */
async function readSavedSettings(): Promise<Partial<Settings> | null> {
  const file = settingsFile();
  const info = await stat(file).catch(() => null);
  if (!info) return null;
  const stamp = fileStamp(file, info);
  const cache = settingsCache();
  if (cache.entry?.stamp === stamp) return cache.entry.saved;
  const readAt = Date.now();
  const raw = await readFile(file, "utf8").catch(() => null);
  if (raw === null) return null;
  try {
    const json: unknown = JSON.parse(raw);
    const parsed = settingsFileSchema.safeParse(json);
    if (!parsed.success) warnAboutSettings(firstIssue(parsed.error));
    // One bad field (a hand-edited concurrency, say) must not throw away the media folder and the rest.
    const saved = parsed.success ? parsed.data : salvageSettings(json);
    if (isSettled(info.mtimeMs, readAt)) cache.entry = { stamp, saved };
    return saved;
  } catch (error) {
    warnAboutSettings(error instanceof Error ? error.message : String(error));
    return null;
  }
}

const defined = <T extends object>(value: T) => Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as Partial<T>;

export async function getSettings(): Promise<Settings> {
  const fallback = defaults();
  const cached = await readSavedSettings();
  // A copy, so a caller that changes a list or an object cannot change what the next caller gets.
  return cached ? { ...fallback, ...defined(structuredClone(cached)) } : fallback;
}

/** Folder names are case-insensitive on Windows, so one pause per folder. Anything that is not a folder name matches no row. */
function normalizePausedAccounts(accounts: readonly string[]): string[] {
  const kept = new Map<string, string>();
  for (const folder of accounts.map((raw) => raw.trim())) {
    if (isValidFolderName(folder) && !kept.has(folder.toLowerCase())) kept.set(folder.toLowerCase(), folder);
  }
  return [...kept.values()];
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const parsed = settingsPatchSchema.safeParse(patch);
  if (!parsed.success) throw new Error(firstIssue(parsed.error));
  const saved = parsed.data;
  const next: Settings = { ...(await getSettings()), ...defined(saved) };
  if (saved.pausedAccounts) next.pausedAccounts = normalizePausedAccounts(saved.pausedAccounts);
  const root = await stat(next.mediaRoot).catch(() => null);
  if (!root?.isDirectory()) throw new Error(`The media folder ${next.mediaRoot} doesn't exist.`);
  // Only a changed media folder is checked, and only in the packaged app. From source the media root is the
  // repo root and the state folder is <repo>/.gather, so the layout the check rejects is the supported one.
  if (saved.mediaRoot !== undefined && isPackaged()) {
    assertSafeMediaRoot(next.mediaRoot, [envAppDir(), gatherHome()].filter((dir): dir is string => dir !== undefined));
  }
  await writeJson(settingsFile(), next);
  settingsCache().entry = null;
  notifySyncChange();
  return next;
}

// One at a time: two runs that end together would each save a list without the other's account.
const pauseWrites = serial();

/** Pauses or resumes one account's updates. Returns the whole pause list. */
export function setAccountPaused(folder: string, paused: boolean): Promise<string[]> {
  return pauseWrites(async () => {
    const key = folder.toLowerCase();
    const others = (await getSettings()).pausedAccounts.filter((name) => name.toLowerCase() !== key);
    return (await saveSettings({ pausedAccounts: paused ? [...others, folder] : others })).pausedAccounts;
  });
}

/**
 * The scheduler's own note of when it is due next, kept apart from the user's settings so it can be
 * rewritten on every pass without touching settings.json. A missing or unreadable file reads as "no
 * plan yet", which the scheduler treats as "start counting from now".
 */
export async function getScheduleState(): Promise<ScheduleState> {
  const json = await readJson(stateFile("schedule.json"));
  if (!isRecord(json)) return {};
  return {
    ...(typeof json.nextDueAt === "string" ? { nextDueAt: json.nextDueAt } : {}),
    ...(typeof json.frequency === "string" ? { frequency: json.frequency } : {}),
  };
}

export async function saveScheduleState({ nextDueAt, frequency }: ScheduleState): Promise<void> {
  await writeJson(stateFile("schedule.json"), { ...(nextDueAt ? { nextDueAt } : {}), ...(frequency ? { frequency } : {}) });
}

/** An account's post count as last looked up, so most runs skip the extra request (see total-probe.ts). */
export interface CachedTotal {
  total: number;
  at: string;
}

/** A missing or unreadable file reads as "nothing cached": the next run just looks the count up again. */
async function readTotals(): Promise<Record<string, CachedTotal>> {
  const json = await readJson(stateFile("totals.json"));
  if (!isRecord(json)) return {};
  const totals: Record<string, CachedTotal> = {};
  for (const [key, entry] of Object.entries(json)) {
    if (!isRecord(entry)) continue;
    const { total, at } = entry;
    if (typeof total === "number" && total > 0 && typeof at === "string" && !Number.isNaN(Date.parse(at))) totals[key] = { total, at };
  }
  return totals;
}

export async function getCachedTotal(key: string): Promise<CachedTotal | undefined> {
  return (await readTotals())[key];
}

// Two runs can finish their lookups at once; chained, neither overwrites the other's entry.
const totalsWrites = serial();

export function saveCachedTotal(key: string, total: number, at: Date = new Date()): Promise<void> {
  return totalsWrites(async () => {
    const totals = await readTotals();
    totals[key] = { total, at: at.toISOString() };
    await writeJson(stateFile("totals.json"), totals);
  });
}

function isRunRecord(value: unknown): value is Run {
  if (!isRecord(value)) return false;
  const { id, spec, steps, status, stepIndex, counts, scheduled, remote } = value;
  return (
    typeof id === "string" &&
    isValidRunId(id) &&
    typeof status === "string" &&
    RUN_STATUSES.includes(status) &&
    Number.isInteger(stepIndex) &&
    isRecord(counts) &&
    ["saved", "skipped", "failed"].every((key) => typeof counts[key] === "number") &&
    (scheduled === undefined || typeof scheduled === "boolean") &&
    (remote === undefined || typeof remote === "boolean") &&
    isRecord(spec) &&
    typeof spec.account === "string" &&
    Array.isArray(steps) &&
    steps.every((step) => isRecord(step) && typeof step.label === "string" && Array.isArray(step.argv) && step.argv.every((arg) => typeof arg === "string"))
  );
}

export async function saveRun(run: Run): Promise<void> {
  assertRunId(run.id);
  await writeJson(runFile(run.id), run);
  notifySyncChange();
}

/**
 * Parsed run records by file path. History re-renders every 2 s during a run and lists every record; a finished
 * record never changes, so a stat replaces reading and parsing it again. A rewrite changes mtime or size.
 */
const runCache = new Map<string, { mtimeMs: number; size: number; run: Run }>();

export async function getRun(id: string): Promise<Run | undefined> {
  if (!isValidRunId(id)) return undefined;
  const file = runFile(id);
  const info = await stat(file).catch(() => null);
  if (!info) {
    runCache.delete(file);
    return undefined;
  }
  const cached = runCache.get(file);
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return structuredClone(cached.run);
  const parsed = await readJson(file);
  if (!isRunRecord(parsed)) return undefined;
  runCache.set(file, { mtimeMs: info.mtimeMs, size: info.size, run: structuredClone(parsed) });
  return parsed;
}

/** Ids of the stored run records, newest first. Reads the folder listing only, never a record. */
async function listRunIds(): Promise<string[]> {
  const names = await readdir(runsDir()).catch(() => []);
  return names
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .filter(isValidRunId)
    .sort(compareRunIds);
}

export async function listRuns(limit = 200): Promise<Run[]> {
  const ids = await listRunIds();
  // The id is the order (see compareRunIds), so reading stops once `limit` readable records are found;
  // a corrupt file in the newest window is skipped and the next one takes its place.
  const runs: Run[] = [];
  // The first batch is the whole window, so an unlimited read stays one parallel pass.
  const step = Math.max(1, Math.min(limit, ids.length));
  for (let from = 0; from < ids.length && runs.length < limit; from += step) {
    for (const run of await Promise.all(ids.slice(from, from + step).map(getRun))) {
      if (run && runs.length < limit) runs.push(run);
    }
  }
  return runs;
}

export async function appendLog(id: string, chunk: string): Promise<void> {
  assertRunId(id);
  if (chunk.length === 0) return;
  await mkdir(runsDir(), { recursive: true });
  await appendFile(logFile(id), chunk, "utf8");
}

export interface LogTail {
  text: string;
  /** True when older bytes were left out; `text` then starts at a line boundary. */
  truncated: boolean;
  totalBytes: number;
}

/**
 * Reads only the end of a log. A big update writes tens of thousands of lines, and History must not
 * pull that whole file into memory just to show the last screen.
 */
export async function readLogTail(id: string, maxBytes: number = LOG_TAIL_BYTES): Promise<LogTail> {
  const empty: LogTail = { text: "", truncated: false, totalBytes: 0 };
  if (!isValidRunId(id)) return empty;
  const limit = Math.max(0, Math.floor(maxBytes));
  let handle: FileHandle | undefined;
  try {
    handle = await open(logFile(id), "r");
    const totalBytes = (await handle.stat()).size;
    if (totalBytes === 0) return empty;
    const truncated = totalBytes > limit;
    // One byte more than the cap when truncating: it tells whether the window starts on a line boundary.
    const start = truncated ? totalBytes - limit - 1 : 0;
    const buffer = Buffer.alloc(totalBytes - start);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, start + filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    const bytes = buffer.subarray(0, filled);
    if (!truncated) return { text: bytes.toString("utf8"), truncated, totalBytes };
    let text = bytes.subarray(1).toString("utf8");
    if (bytes[0] !== 0x0a) {
      // The first line is cut in the middle; drop it rather than show half a line.
      const newline = text.indexOf("\n");
      text = newline === -1 ? "" : text.slice(newline + 1);
    }
    return { text, truncated, totalBytes };
  } catch {
    return empty;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function removeRunFiles(id: string): Promise<void> {
  await unlink(runFile(id)).catch(() => {});
  await unlink(logFile(id)).catch(() => {});
  runCache.delete(runFile(id));
}

// A queued, running or stopping record is live state: removing it would hide a run that is still going and leave the
// queue writing to a file nobody lists. Active records never count as history.
async function removeFinished(keep: number): Promise<number> {
  const doomed = (await listRuns(Number.MAX_SAFE_INTEGER)).filter((run) => !isActiveStatus(run.status)).slice(keep);
  for (const run of doomed) await removeRunFiles(run.id);
  return doomed.length;
}

let pruning: Promise<number> | undefined;

/** Every finished run calls this. Runs that end together share one pass instead of racing on the unlinks. */
export function pruneRuns(retention: number): Promise<number> {
  pruning ??= (async () => {
    const keep = Math.max(1, Math.floor(retention));
    // Under the limit, which is the usual case, nothing needs reading: the folder listing is enough.
    if ((await listRunIds()).length <= keep) return 0;
    if ((await listRuns(Number.MAX_SAFE_INTEGER)).length <= keep) return 0;
    return removeFinished(keep);
  })().finally(() => {
    pruning = undefined;
  });
  return pruning;
}

/** Deletes one finished run record and its log. Active runs are refused so live state stays intact. */
export async function deleteRun(id: string): Promise<boolean> {
  const run = await getRun(id);
  if (!run || isActiveStatus(run.status)) return false;
  await removeRunFiles(id);
  return true;
}

/** Deletes all finished run records and logs, keeping active runs and downloaded media untouched. */
export function clearFinishedRuns(): Promise<number> {
  return removeFinished(0);
}

/**
 * Updates stored run records after an account folder is moved/renamed so future updates keep the original
 * site, remote handle, preferences, and Up-to-date status under the new folder name.
 */
export async function renameFolderInRuns(from: string, to: string): Promise<number> {
  const compare = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);
  const moved = (await listRuns(Number.MAX_SAFE_INTEGER)).filter((run) => compare(folderNameFor(run.spec)) === compare(from));
  for (const run of moved) {
    await saveRun({ ...run, spec: { ...run.spec, folder: to } });
    runCache.delete(runFile(run.id));
  }
  return moved.length;
}

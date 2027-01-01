import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { appendFile, mkdir, open, readFile, readdir, rename, stat, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { connect, createServer } from "node:net";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { DEFAULT_SCHEDULE, MAX_INTERVAL_HOURS, MIN_INTERVAL_HOURS, type ScheduleState } from "@grabberx/shared/lib/schedule";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import { STORY_UPDATES } from "@grabberx/shared/lib/spec";
import type { Run, Settings } from "@grabberx/shared/lib/spec";
import { modernSpec } from "@grabberx/shared/lib/tiktok";
import { runsOfSource } from "@/lib/folder-source";
import { compareRunIds } from "@/lib/run-order";
import { gapToKeep } from "@/lib/stop-point";
import { folderKey, runsForFolder } from "@/lib/update-spec";
import { devRoot } from "@/server/dev-root";
import { envAppDir, envGalleryDl, envHome, envMediaRoot, isPackaged } from "@/server/env";
import { readText, replaceFile, retryTransient, statOf } from "@/server/fs-retry";
import { fileStamp, isSettled } from "@/server/fs-stamp";
import { listIdOf } from "@/lib/x-list";
import { assertSafeMediaRoot, isDeviceName, isValidFolderName } from "@/server/paths";
import { mapLimit, serial } from "@/server/pool";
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
  concurrency: z.number().int().min(1, "Choose at least one run at a time.").max(3, "At most three runs at a time."),
  schedule: z.object({ enabled: z.boolean(), frequency: frequencySchema }),
  pausedAccounts: z.array(z.string().trim().min(1, "Choose an account.").max(64, "That folder name is too long.")).max(1000, "That is too many paused accounts."),
  closeToTray: z.boolean(),
  groupPosts: z.boolean(),
  saveCaptions: z.boolean(),
  skipQuietAccounts: z.boolean(),
  storyUpdates: z.enum(STORY_UPDATES),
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
/** The last settings that were saved whole, for when settings.json itself is found damaged. */
const settingsBackup = () => stateFile("settings.json.bak");
const runFile = (id: string) => join(runsDir(), `${id}.json`);
const logFile = (id: string) => join(runsDir(), `${id}.log`);

export interface WriteOptions {
  /**
   * Flush the new contents to the disk before they replace the old file. NTFS journals the rename but not the data,
   * so without it a power cut can leave the file empty or full of zero bytes. Worth its cost for files that can't
   * be rebuilt (settings, the Drive catalog and key); left off for caches written often.
   */
  durable?: boolean;
}

export async function writeAtomic(file: string, data: string, { durable = false }: WriteOptions = {}): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  // Random, not a counter: Next can load this module more than once, and two copies would count alike.
  const temp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    const handle = await open(temp, "w");
    try {
      await handle.writeFile(data, "utf8");
      if (durable) await handle.sync();
    } finally {
      await handle.close();
    }
    await replaceFile(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

/** A JSON file written whole, indented, with the trailing newline. */
export function writeJson(file: string, value: unknown, options?: WriteOptions): Promise<void> {
  return writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`, options);
}

/** What a JSON file holds, or undefined when it is missing or unreadable. */
export async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readText(file)) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * What reading a state file found. Saving over a file that is only locked for a moment, or damaged, would throw
 * away what it holds, so callers that write the file back need to tell these apart from a file that isn't there.
 */
export type JsonFileRead =
  | { kind: "missing" }
  /** It is there but couldn't be opened, even after a few tries (antivirus, a backup tool, another handle). */
  | { kind: "busy"; error: unknown }
  /** It was read but isn't JSON: empty, cut short, or zero bytes after a power cut. */
  | { kind: "damaged" }
  | { kind: "ok"; value: unknown };

export async function readJsonFile(file: string): Promise<JsonFileRead> {
  let raw: string;
  try {
    raw = await readText(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? { kind: "missing" } : { kind: "busy", error };
  }
  try {
    return { kind: "ok", value: JSON.parse(raw) as unknown };
  } catch {
    return { kind: "damaged" };
  }
}

/** Moves a damaged state file aside, so a fresh one can start without losing what the old one held. Null when it is gone already. */
export async function setAsideDamaged(file: string): Promise<string | null> {
  const aside = `${file}.damaged-${Date.now()}`;
  try {
    await retryTransient(() => rename(file, aside));
    return aside;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** False until the first settings save, so the UI can send a new user to the setup screen. */
export async function isConfigured(): Promise<boolean> {
  const info = await statOf(settingsFile());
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
 * A named pipe on Windows, a socket in the temp folder elsewhere, one per state folder. The operating system
 * closes it when its process ends, however it ends, so a lock held this way can't outlive its owner the way a
 * saved process id can: after a crash and a reboot Windows soon gives that id to another process (often a
 * service of another user, which reads as alive), and the runs of the crashed session were never cleaned up.
 */
export function queueLockAddress(home: string): string {
  const id = createHash("sha256")
    .update(process.platform === "win32" ? home.toLowerCase() : home)
    .digest("hex")
    .slice(0, 24);
  return process.platform === "win32" ? `\\\\.\\pipe\\grabberx-queue-${id}` : join(tmpdir(), `grabberx-queue-${id}.sock`);
}

function listenOn(address: string): Promise<Server | NodeJS.ErrnoException> {
  return new Promise((resolve) => {
    // Whoever connects only learns that the lock is held.
    const server = createServer((socket) => socket.destroy());
    server.once("error", (error: NodeJS.ErrnoException) => resolve(error));
    server.listen(address, () => {
      server.removeAllListeners("error");
      server.on("error", (error) => console.warn("grabberX: the queue lock stopped listening.", error));
      // The lock must not keep the process alive on its own.
      server.unref();
      resolve(server);
    });
  });
}

/** Whether a live process answers at the address. */
function answers(address: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(address);
    const done = (alive: boolean) => {
      socket.destroy();
      resolve(alive);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.setTimeout(2000, () => done(true));
  });
}

/**
 * Takes the lock at `address`: the server while it is held, "taken" when a live process holds it, or the error
 * when the address can't be used at all.
 */
export async function holdLock(address: string): Promise<Server | "taken" | NodeJS.ErrnoException> {
  const first = await listenOn(address);
  if (!(first instanceof Error)) return first;
  if (first.code !== "EADDRINUSE") return first;
  // A pipe only exists while its owner does. A socket file can be left behind by a crash: try it first.
  if (process.platform === "win32" || (await answers(address))) return "taken";
  await unlink(address).catch(() => {});
  const second = await listenOn(address);
  if (!(second instanceof Error)) return second;
  return second.code === "EADDRINUSE" ? "taken" : second;
}

const queueLocks = () => globalSingleton("store.queueLocks", () => new Map<string, Server>());

/**
 * Whether this process may treat the runs on disk as its own. Another live process (a second server, a
 * build collecting page data) that imports the queue must not mark a running download as interrupted or
 * sweep its files, so the first process holds a lock that the system drops when it ends (`queueLockAddress`).
 * Only when that can't be used is the saved process id trusted, as before.
 */
export async function claimQueueLock(): Promise<boolean> {
  const home = gatherHome();
  const file = stateFile("queue.lock");
  if (queueLocks().has(home)) return true;
  const held = await holdLock(queueLockAddress(home));
  if (held === "taken") return false;
  if (held instanceof Error) {
    console.warn("grabberX: could not take the queue lock, so the saved process id decides.", held);
    const owner = Number((await readFile(file, "utf8").catch(() => "")).trim());
    if (Number.isInteger(owner) && owner > 0 && owner !== process.pid && isProcessAlive(owner)) return false;
  } else {
    queueLocks().set(home, held);
  }
  // Still written, so the file says who owns the queue when someone looks.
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
    saveCaptions: true,
    skipQuietAccounts: true,
    storyUpdates: "account",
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
const settingsCache = () =>
  globalSingleton("settings", () => ({
    entry: null as { stamp: string; saved: Partial<Settings> } | null,
    /** Concurrent thumbnail/media requests share one stat + read instead of racing the disk. */
    reading: null as Promise<SavedSettings> | null,
    /** A damaged file being moved aside and replaced from the backup, so two readers don't both do it. */
    recovering: null as Promise<void> | null,
  }));

function salvageSettings(json: unknown): Partial<Settings> {
  if (!isRecord(json)) return {};
  const valid = Object.entries(settingsShape.shape).flatMap(([key, schema]) => {
    const result = schema.safeParse(json[key]);
    return result.success ? [[key, result.data] as const] : [];
  });
  return settingsFileSchema.parse(Object.fromEntries(valid));
}

/** The usable part of parsed settings JSON. One bad field (a hand-edited concurrency, say) must not throw away the media folder and the rest. */
function settingsFrom(json: unknown): Partial<Settings> {
  const parsed = settingsFileSchema.safeParse(json);
  if (!parsed.success) warnAboutSettings(firstIssue(parsed.error));
  return parsed.success ? parsed.data : salvageSettings(json);
}

/**
 * Puts the last good settings back in place of a damaged settings.json, keeping the damaged file aside. With no
 * backup the file is only moved aside, so the setup screen asks again instead of the defaults quietly standing
 * in for the user's media folder, and a later save writing them over it for good.
 */
async function recoverDamagedSettings(): Promise<void> {
  const file = settingsFile();
  const backup = await readJsonFile(settingsBackup());
  const aside = await setAsideDamaged(file);
  if (backup.kind === "ok" && isRecord(backup.value)) {
    await writeAtomic(file, `${JSON.stringify(backup.value, null, 2)}\n`, { durable: true });
    console.warn(`grabberX: settings.json was damaged, so the last saved copy was put back${aside ? ` (the damaged file is ${aside})` : ""}.`);
  } else {
    console.warn(`grabberX: settings.json was damaged and there was no saved copy${aside ? `; it was kept as ${aside}` : ""}.`);
  }
}

type SavedSettings = { kind: "missing" } | { kind: "busy"; error: unknown } | { kind: "ok"; saved: Partial<Settings> };

/** What the settings file holds. A damaged file is replaced from the backup first. */
async function readSavedSettingsNow(isCurrent: () => boolean): Promise<SavedSettings> {
  const file = settingsFile();
  const info = await statOf(file);
  const stamp = info && fileStamp(file, info);
  const cache = settingsCache();
  if (stamp && cache.entry?.stamp === stamp) return { kind: "ok", saved: cache.entry.saved };
  const readAt = Date.now();
  const read = await readJsonFile(file);
  if (read.kind === "missing") return read;
  if (read.kind === "busy") {
    warnAboutSettings(read.error instanceof Error ? read.error.message : String(read.error));
    return read;
  }
  if (read.kind === "damaged") {
    cache.recovering ??= recoverDamagedSettings().finally(() => (cache.recovering = null));
    await cache.recovering;
    const again = await readJsonFile(file);
    if (again.kind === "ok") return { kind: "ok", saved: settingsFrom(again.value) };
    return again.kind === "busy" ? again : { kind: "missing" };
  }
  const saved = settingsFrom(read.value);
  if (stamp && isSettled(info.mtimeMs, readAt) && isCurrent()) cache.entry = { stamp, saved };
  return { kind: "ok", saved };
}

function readSavedSettings(): Promise<SavedSettings> {
  const cache = settingsCache();
  if (cache.reading) return cache.reading;
  const job: Promise<SavedSettings> = readSavedSettingsNow(() => cache.reading === job).finally(() => {
    if (cache.reading === job) cache.reading = null;
  });
  cache.reading = job;
  return job;
}

const defined = <T extends object>(value: T) => Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as Partial<T>;

function withDefaults(saved: Partial<Settings> | null): Settings {
  const fallback = defaults();
  if (!saved) return fallback;
  // Fast shallow-plus-nested copy instead of V8 structuredClone (called on every media/thumbnail request).
  const next: Settings = { ...fallback, ...defined(saved) };
  if (saved.cookies) next.cookies = { ...saved.cookies };
  if (saved.defaultLayout) {
    next.defaultLayout =
      saved.defaultLayout.kind === "custom" ? { kind: "custom", template: [...saved.defaultLayout.template] } : { ...saved.defaultLayout };
  }
  if (saved.schedule) next.schedule = { ...saved.schedule, frequency: { ...saved.schedule.frequency } };
  if (saved.pausedAccounts) next.pausedAccounts = [...saved.pausedAccounts];
  return next;
}

/** Never throws: settings that can't be read right now show as the defaults, so a page still renders. */
export async function getSettings(): Promise<Settings> {
  const read = await readSavedSettings();
  return withDefaults(read.kind === "ok" ? read.saved : null);
}

/** Folder names are case-insensitive on Windows, so one pause per folder. Anything that is not a folder name matches no row. */
function normalizePausedAccounts(accounts: readonly string[]): string[] {
  const kept = new Map<string, string>();
  for (const folder of accounts.map((raw) => raw.trim())) {
    if (isValidFolderName(folder) && !kept.has(folder.toLowerCase())) kept.set(folder.toLowerCase(), folder);
  }
  return [...kept.values()];
}

// One at a time: two saves that read the file together would each write it without the other's change, e.g. a
// run's automatic pause and a rename moving the paused list.
const settingsWrites = () => globalSingleton("settings.writes", () => serial());

async function saveSettingsNow(patch: Partial<Settings>): Promise<Settings> {
  const parsed = settingsPatchSchema.safeParse(patch);
  if (!parsed.success) throw new Error(firstIssue(parsed.error));
  const saved = parsed.data;
  const read = await readSavedSettings();
  // Writing the defaults plus this change over settings that are only locked for a moment would lose the rest.
  if (read.kind === "busy") throw new Error("Your settings couldn't be read just now, so nothing was changed. Try again in a moment.");
  const next: Settings = { ...withDefaults(read.kind === "ok" ? read.saved : null), ...defined(saved) };
  if (saved.pausedAccounts) next.pausedAccounts = normalizePausedAccounts(saved.pausedAccounts);
  const root = await stat(next.mediaRoot).catch(() => null);
  if (!root?.isDirectory()) throw new Error(`The media folder ${next.mediaRoot} doesn't exist.`);
  // Only a changed media folder is checked, and only in the packaged app. From source the media root is the
  // repo root and the state folder is <repo>/.gather, so the layout the check rejects is the supported one.
  if (saved.mediaRoot !== undefined && isPackaged()) {
    assertSafeMediaRoot(next.mediaRoot, [envAppDir(), gatherHome()].filter((dir): dir is string => dir !== undefined));
  }
  await writeJson(settingsFile(), next, { durable: true });
  // The backup comes second, so it always holds settings that were whole when written.
  await writeJson(settingsBackup(), next, { durable: true }).catch((error: unknown) => console.warn("grabberX: could not keep a copy of the settings.", error));
  settingsCache().entry = null;
  settingsCache().reading = null;
  notifySyncChange();
  return next;
}

export function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  return settingsWrites()(() => saveSettingsNow(patch));
}

/**
 * Changes the pause list as it is when the change is written, not as it was read earlier, so a pause made in
 * between (a run pausing a gone account) is kept. Returns the whole list.
 */
export function updatePausedAccounts(change: (current: string[]) => string[]): Promise<string[]> {
  return settingsWrites()(async () => {
    const current = (await getSettings()).pausedAccounts;
    return (await saveSettingsNow({ pausedAccounts: change(current) })).pausedAccounts;
  });
}

/** Pauses or resumes one account's updates. Returns the whole pause list. */
export function setAccountPaused(folder: string, paused: boolean): Promise<string[]> {
  const key = folder.toLowerCase();
  return updatePausedAccounts((current) => {
    const others = current.filter((name) => name.toLowerCase() !== key);
    return paused ? [...others, folder] : others;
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

/**
 * Parsed run records by file path, shared across Next chunks via globalSingleton. History and Library list every
 * record often; finished records never change, and the runs directory listing is cached by settled mtime.
 */
const runsCache = () =>
  globalSingleton("store.runs", () => ({
    byFile: new Map<string, { stamp: string; run: Run }>(),
    dir: null as { path: string; mtimeMs: number; ids: string[] } | null,
  }));

export async function saveRun(run: Run): Promise<void> {
  assertRunId(run.id);
  await writeJson(runFile(run.id), run);
  runsCache().dir = null;
  notifySyncChange();
}

export async function getRun(id: string): Promise<Run | undefined> {
  if (!isValidRunId(id)) return undefined;
  const file = runFile(id);
  const { byFile } = runsCache();
  const info = await statOf(file);
  if (!info) {
    byFile.delete(file);
    return undefined;
  }
  const stamp = fileStamp(file, info);
  const cached = byFile.get(file);
  if (cached?.stamp === stamp) return structuredClone(cached.run);
  const parsed = await readJson(file);
  if (!isRunRecord(parsed)) return undefined;
  const run = { ...parsed, spec: modernSpec(parsed.spec) };
  byFile.set(file, { stamp, run: structuredClone(run) });
  return run;
}

/** Ids of the stored run records, newest first. Reads the folder listing only when the runs folder mtime changes. */
async function listRunIds(): Promise<string[]> {
  const dir = runsDir();
  const cache = runsCache();
  const info = await statOf(dir);
  if (!info) {
    cache.dir = null;
    return [];
  }
  if (cache.dir?.path === dir && cache.dir.mtimeMs === info.mtimeMs) return cache.dir.ids;
  const readAt = Date.now();
  const names = await readdir(dir).catch(() => []);
  const ids = names
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .filter(isValidRunId)
    .sort(compareRunIds);
  cache.dir = isSettled(info.mtimeMs, readAt) ? { path: dir, mtimeMs: info.mtimeMs, ids } : null;
  return ids;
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

/** A record saved for a run that was then refused before it was queued. */
export async function discardRunRecord(id: string): Promise<void> {
  assertRunId(id);
  await removeRunFiles(id);
}

/** Whether the file is gone. Windows refuses for a moment while a virus scanner or a backup has it open. */
async function removeFile(file: string): Promise<boolean> {
  try {
    await retryTransient(() => unlink(file), { attempts: 10 });
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/** Whether the record is gone. Its log goes only with it: a run that stays has to say what happened. */
async function removeRunFiles(id: string): Promise<boolean> {
  const gone = await removeFile(runFile(id));
  if (gone) await removeFile(logFile(id));
  const cache = runsCache();
  cache.byFile.delete(runFile(id));
  cache.dir = null;
  return gone;
}

const clearedPhoneRunsFile = () => stateFile("cleared-phone-runs.json");
const clearedWrites = () => globalSingleton("store.clearedPhoneRuns", () => serial());
/** More than any phone has waiting; the oldest go first. */
const CLEARED_KEPT = 500;

async function readClearedPhoneRuns(): Promise<string[]> {
  const saved = await readJson(clearedPhoneRunsFile());
  return Array.isArray(saved) ? saved.filter((id) => typeof id === "string" && isValidRunId(id)) : [];
}

/**
 * Runs of a phone that left the history while their files were still on the way. The phone says again and again that
 * such a run is arriving, and each time would bring it back.
 */
export const wasClearedArriving = async (id: string): Promise<boolean> => (await readClearedPhoneRuns()).includes(id);

/** The run arrived in full, so it is a new thing to tell. */
export function arrivedAfterAll(id: string): Promise<void> {
  return clearedWrites()(async () => {
    const saved = await readClearedPhoneRuns();
    if (saved.includes(id)) await writeJson(clearedPhoneRunsFile(), saved.filter((other) => other !== id));
  });
}

async function rememberArriving(doomed: readonly Run[]): Promise<void> {
  const ids = doomed.filter((run) => run.phone && run.status === "interrupted").map((run) => run.id);
  if (ids.length === 0) return;
  await clearedWrites()(async () => writeJson(clearedPhoneRunsFile(), [...new Set([...(await readClearedPhoneRuns()), ...ids])].slice(-CLEARED_KEPT)));
}

/** A run may be the last to say whose account its folder is, or that posts are missing, so that is kept before it goes. */
async function rememberAccountsOf(doomed: readonly Run[], all: readonly Run[]): Promise<void> {
  const folders = [...new Set(doomed.filter((run) => !run.folderRetired).map((run) => folderNameFor(run.spec)))];
  if (folders.length === 0) return;
  // Imported here because that module reads this one.
  const { settleFolderSources } = await import("@/server/folder-site");
  const { rememberGaps } = await import("@/server/gallery-state");
  const sources = await settleFolderSources((await getSettings()).mediaRoot, folders, all);
  const gone = new Set(doomed.map((run) => run.id));
  await rememberGaps(
    folders.map((folder) => {
      const from = sources.get(folderKey(folder));
      return { folder, gap: gapToKeep(runsOfSource(runsForFolder(folder, all), from?.source), gone, from?.gap) };
    }),
  );
}

// A queued, running or stopping record is live state: removing it would hide a run that is still going and leave the
// queue writing to a file nobody lists. Active records never count as history.
async function removeFinished(keep: number): Promise<ClearedHistory> {
  const all = await listRuns(Number.MAX_SAFE_INTEGER);
  const doomed = all.filter((run) => !isActiveStatus(run.status)).slice(keep);
  await rememberAccountsOf(doomed, all);
  await rememberArriving(doomed);
  const gone = await mapLimit(doomed, 8, (run) => removeRunFiles(run.id));
  const removed = gone.filter(Boolean).length;
  if (removed > 0) notifySyncChange();
  return { removed, kept: doomed.length - removed };
}

export interface ClearedHistory {
  removed: number;
  /** Runs that are over but whose record Windows didn't let go. */
  kept: number;
}

/** Records nobody can read, which no list shows, and logs whose record is gone. A file that is only busy stays. */
async function removeDebris(): Promise<void> {
  const names = await readdir(runsDir()).catch(() => []);
  const records = new Set(names.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -".json".length)));
  await mapLimit([...records].filter(isValidRunId), 8, async (id) => {
    const read = await readJsonFile(runFile(id));
    if (read.kind === "damaged" || (read.kind === "ok" && !isRunRecord(read.value))) await removeRunFiles(id);
  });
  const logs = names.filter((name) => name.endsWith(".log")).map((name) => name.slice(0, -".log".length));
  await mapLimit(logs.filter((id) => isValidRunId(id) && !records.has(id)), 8, (id) => removeFile(logFile(id)));
}

let pruning: Promise<number> | undefined;

/** Every finished run calls this. Runs that end together share one pass instead of racing on the unlinks. */
export function pruneRuns(retention: number): Promise<number> {
  pruning ??= (async () => {
    const keep = Math.max(1, Math.floor(retention));
    // Under the limit, which is the usual case, nothing needs reading: the folder listing is enough.
    if ((await listRunIds()).length <= keep) return 0;
    if ((await listRuns(Number.MAX_SAFE_INTEGER)).length <= keep) return 0;
    return (await removeFinished(keep)).removed;
  })().finally(() => {
    pruning = undefined;
  });
  return pruning;
}

/** Deletes one finished run record and its log. Active runs are refused so live state stays intact. */
export async function deleteRun(id: string): Promise<boolean> {
  const run = await getRun(id);
  if (!run || isActiveStatus(run.status)) return false;
  await rememberAccountsOf([run], await listRuns(Number.MAX_SAFE_INTEGER));
  await rememberArriving([run]);
  return removeRunFiles(id);
}

/**
 * Deletes the record and log of every run that is over, however it ended, and whatever is left of others. Active runs
 * and downloaded files stay. `clearHistory` (`server/history.ts`) first ends the runs that only look active.
 */
export async function clearFinishedRuns(): Promise<ClearedHistory> {
  const cleared = await removeFinished(0);
  await removeDebris();
  return cleared;
}

async function retireRuns(runs: readonly Run[], folder: string): Promise<void> {
  const compare = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);
  const folderRetired = new Date().toISOString();
  for (const run of runs.filter((entry) => !entry.folderRetired && compare(folderNameFor(entry.spec)) === compare(folder))) {
    await saveRun({ ...run, folderRetired });
    runsCache().byFile.delete(runFile(run.id));
  }
}

/** The runs under a name that a new folder takes belong to a folder that is gone. */
export const retireFolderRuns = async (folder: string): Promise<void> => retireRuns(await listRuns(Number.MAX_SAFE_INTEGER), folder);

/**
 * Updates stored run records after an account folder is moved/renamed so future updates keep the original
 * site, remote handle, preferences, and Up-to-date status under the new folder name.
 */
export async function renameFolderInRuns(from: string, to: string): Promise<number> {
  const compare = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);
  const runs = await listRuns(Number.MAX_SAFE_INTEGER);
  // Runs already filed under the new name belong to an account whose folder was deleted. Mixed in with the
  // moved folder's runs, the newest of them could make Update download that account into this folder.
  if (compare(from) !== compare(to)) {
    await retireRuns(runs, to);
  }
  const moved = runs.filter((run) => !run.folderRetired && compare(folderNameFor(run.spec)) === compare(from));
  for (const run of moved) {
    await saveRun({ ...run, spec: { ...run.spec, folder: to } });
    runsCache().byFile.delete(runFile(run.id));
  }
  return moved.length;
}

/**
 * Reassigns specific run records from `from` to new folder names after splitting a mixed-site folder.
 * Leaves other runs on `from` untouched so each resulting folder keeps only its own site's history.
 */
export async function reassignFolderRuns(from: string, assignments: ReadonlyMap<string, string>): Promise<number> {
  if (assignments.size === 0) return 0;
  const compare = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);
  const runs = await listRuns(Number.MAX_SAFE_INTEGER);
  let changed = 0;
  for (const run of runs) {
    if (run.folderRetired || compare(folderNameFor(run.spec)) !== compare(from)) continue;
    const target = assignments.get(run.id);
    if (!target || target === run.spec.folder) continue;
    await saveRun({ ...run, spec: { ...run.spec, folder: target } });
    runsCache().byFile.delete(runFile(run.id));
    changed += 1;
  }
  return changed;
}

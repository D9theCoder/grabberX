import "server-only";
import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import type { IncomingMessage } from "node:http";
import { copyFile, mkdir, open, rename, rmdir, stat, unlink, utimes } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import { newestOfPhoneRun } from "@grabberx/shared/lib/phone-downloads";
import type { PhoneAccount, PhoneFileAnswer } from "@grabberx/shared/lib/phone-downloads";
import { isSinglesFolder, mayBeSingle } from "@grabberx/shared/lib/singles";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import type { ErrorKind, JobSpec, Run, Settings } from "@grabberx/shared/lib/spec";
import { buildCommand, WORKER_PARTS_DIR } from "@grabberx/shared/lib/command";
import { cutoffSiteOf, minPostId, tipForSpec } from "@grabberx/shared/lib/twitter-id";
import { pickErrorKind } from "@grabberx/shared/lib/error-kind";
import { classifyError } from "@grabberx/shared/lib/parse-line";
import { isHost } from "@grabberx/shared/lib/links";
import { isListEnd, missedPostEntries, missedPostsInLog, newestListedIn } from "@grabberx/shared/lib/post-info";
import { siteKey } from "@grabberx/shared/lib/request-site";
import { isStory, takesPosts } from "@grabberx/shared/lib/stories";
import { buildUpdateSpec, folderKey, groupRunsByFolder, runsForFolder } from "@/lib/update-spec";
import { archiveStamp, readAllArchiveEntries, readArchiveTip } from "@/server/archive";
import { settleFolderSources } from "@/server/folder-site";
import { freeGB } from "@/server/disk-space";
import { invalidateAccountStats, listAccounts } from "@/server/library";
import { markWhole } from "@/server/caption-index";
import { claimForPhone } from "@/server/library-commands";
import { invalidateMediaPathCache, MediaPathError, mediaTargetPath, parseRelativePath } from "@/server/media";
import { isValidFolderName, resolveAccountDir } from "@/server/paths";
import { mapLimit } from "@/server/pool";
import { hasSite, holdForPhone, releasePhone } from "@/server/phone-hold";
import { requestBudget } from "@/server/request-budget";
import { nameNow } from "@/server/phone-changes";
import { runQueue } from "@/server/run-queue";
import { folderProblem, prepareRunSpec } from "@/server/run-request";
import { appendLog, arrivedAfterAll, getRun, getSettings, listRuns, saveRun, wasClearedArriving } from "@/server/store";
import { dropCheckResult } from "@/server/update-check-store";
import { folderChanged } from "@/server/warm-signal";

/**
 * Takes in what a phone downloaded by itself while the PC was off, and tells a phone what the PC already has, so
 * neither downloads a file the other holds.
 *
 * The phone's run goes into History before its files arrive. An update works out where to start from the runs there
 * (`buildUpdateSpec`), so a phone that fetched only the newest posts, or whose files came halfway, can never make the PC
 * believe the account is complete.
 */

export type Answer<T> = { status: number; body: ({ ok: true } & T) | { ok: false; error: string } };
const refuse = (status: number, error: string) => ({ status, body: { ok: false as const, error } });
const answer = <T extends object>(body: T) => ({ status: 200, body: { ok: true as const, ...body } });

/** Every account on this PC with how to update it, and a stamp that changes when its archive does. */
export async function phoneAccounts(): Promise<PhoneAccount[]> {
  const [settings, accounts, runs] = await Promise.all([getSettings(), listAccounts(), listRuns(Number.MAX_SAFE_INTEGER)]);
  const history = groupRunsByFolder(runs);
  const paused = new Set(settings.pausedAccounts.map(folderKey));
  const sources = await settleFolderSources(settings.mediaRoot, accounts.filter((entry) => !entry.remote).map((entry) => entry.folder), runs);
  const found = await mapLimit(accounts, 8, async (entry): Promise<PhoneAccount | null> => {
    if (entry.remote || !isValidFolderName(entry.folder)) return null;
    const stamp = await archiveStamp(join(resolveAccountDir(settings.mediaRoot, entry.folder), "archive.sqlite3"));
    if (stamp === null) return null;
    const archiveTip = await readArchiveTip(settings.mediaRoot, entry.folder);
    const plan = buildUpdateSpec(entry.folder, entry, history.get(folderKey(entry.folder)) ?? [], settings, {
      archiveTip,
      from: sources.get(folderKey(entry.folder)),
    });
    return {
      folder: entry.folder,
      stamp: createHash("sha1").update(stamp).digest("hex").slice(0, 16),
      paused: paused.has(folderKey(entry.folder)),
      spec: plan.ok ? plan.data.spec : null,
    };
  });
  return found.filter((account) => account !== null);
}

/** What the account's archive holds, one entry per line. Null when there is none. */
export async function archiveLines(folder: string): Promise<string | null> {
  if (folderProblem(folder) !== null) return null;
  const file = join(resolveAccountDir((await getSettings()).mediaRoot, folder), "archive.sqlite3");
  if ((await archiveStamp(file)) === null) return null;
  const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
  try {
    const rows = db.prepare("SELECT entry FROM archive").all() as { entry: unknown }[];
    return rows.map(({ entry }) => `${String(entry)}\n`).join("");
  } finally {
    db.close();
  }
}

const leaseSchema = z.strictObject({
  // A site id or a host name, as `siteKey` makes them; nothing else gets a request count on the PC.
  site: z.string().min(1).max(253).regex(/^[a-z0-9.-]+$/),
  state: z.enum(["going", "end"]),
  /** Requests made since the phone last said, and what the site says is left of its limit. */
  requests: z.number().int().min(0).max(100_000).default(0),
  limitedFor: z.number().min(0).max(86_400).optional(),
});

/** A phone asks to download from a site, says it still is, or is done. `go` is false while the PC has the site. */
export async function phoneLease(phone: string, body: unknown): Promise<Answer<{ go: boolean; reason?: string }>> {
  const parsed = leaseSchema.safeParse(body);
  if (!parsed.success) return refuse(400, "That request wasn't valid.");
  const { state, requests, limitedFor } = parsed.data;
  // A phone from before TikTok was a site names it by its host.
  const site = isHost(parsed.data.site, "tiktok.com") ? "tiktok" : parsed.data.site;
  if (requests > 0) await requestBudget.spend(site, requests);
  if (limitedFor) await requestBudget.limited(site, limitedFor);
  if (state === "end") {
    releasePhone(phone);
    void runQueue.resume();
    return answer({ go: true });
  }
  await runQueue.whenReady();
  // A phone that has the site keeps it. One that starts, or comes back into reach halfway, waits for the PC to finish.
  const busy = !hasSite(phone, site) && runQueue.list().find((run) => run.status !== "queued" && siteKey(run.spec) === site);
  if (busy) return answer({ go: false, reason: `The PC is downloading ${folderNameFor(busy.spec)}.` });
  holdForPhone(phone, site);
  return answer({ go: true });
}

const runSchema = z.strictObject({
  id: z.string().min(1).max(160),
  spec: z.unknown(),
  /** "arriving" while its files are still on their way: kept as a run that was cut off until they are all here. */
  status: z.enum(["arriving", "done", "failed", "stopped", "interrupted"]),
  counts: z.strictObject({ saved: z.number().int().min(0), skipped: z.number().int().min(0), failed: z.number().int().min(0) }),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime(),
  diskFull: z.boolean().optional(),
  /** The stories couldn't be read; the posts were. A phone from before stories never says it. */
  storyFailed: z.boolean().optional(),
  log: z.string().max(256 * 1024).optional(),
});

const pad = (value: number) => String(value).padStart(2, "0");

/** Sorts among the PC's own runs by when it started, and is the same each time the phone sends the run. */
function runIdFor(phoneId: string, startedAt: string, folder: string): string {
  const at = new Date(startedAt);
  const day = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  const time = `${pad(at.getHours())}-${pad(at.getMinutes())}-${pad(at.getSeconds())}`;
  return `${day}T${time}_${folder}-phone-${createHash("sha1").update(phoneId).digest("hex").slice(0, 8)}`;
}

/**
 * The phone's run with this PC's own way of reaching the site. The next update copies the latest run's settings, and the
 * phone's sign-in, proxy and one-at-a-time downloads are not the PC's.
 */
async function asOnThisPc(spec: JobSpec, folder: string, settings: Settings): Promise<JobSpec> {
  const before = runsForFolder(folder, await listRuns(Number.MAX_SAFE_INTEGER)).find((run) => !run.phone)?.spec.advanced;
  const advanced = { ...spec.advanced, cookies: before?.cookies ?? settings.cookies, writeMetadata: before?.writeMetadata ?? false };
  delete advanced.proxy;
  delete advanced.parallel;
  if (before?.proxy) advanced.proxy = before.proxy;
  if (before?.parallel) advanced.parallel = before.parallel;
  return { ...spec, advanced };
}

function errorKindOf(log: string): ErrorKind {
  const errors = log.split("\n").filter((line) => /^\[[^\]]+\]\[error\]/.test(line));
  return pickErrorKind(new Set(errors.map(classifyError).filter((kind) => kind !== null)));
}

/**
 * Milliseconds the phone's clock was ahead when the run began and when it ended, by the site's own (`grabberx_walk.py`):
 * updates start from when a run began. Only a line of its own counts, as a post's title can hold any words.
 */
function phoneClocksIn(log: string): [number, number] {
  const said = [...log.matchAll(/^\[grabberX\]\[info\] This phone's clock is (-?\d{1,10}) seconds ahead\r?$/gm)].map(([, seconds]) => Number(seconds) * 1000);
  return [said[0] ?? 0, said.at(-1) ?? 0];
}

/** The folder is on this PC under that name. */
const isFolderHere = async (folder: string): Promise<boolean> => (await stat(resolveAccountDir((await getSettings()).mediaRoot, folder)).catch(() => null))?.isDirectory() === true;

/** Puts a phone's run in History, or brings the one that is there up to date. */
export async function recordPhoneRun(body: unknown): Promise<Answer<{ runId: string }>> {
  const parsed = runSchema.safeParse(body);
  if (!parsed.success) return refuse(400, "That run wasn't valid.");
  const { id, status, counts, diskFull, storyFailed, log } = parsed.data;
  const [aheadAtStart, aheadAtEnd] = phoneClocksIn(log ?? "");
  const startedAt = new Date(Date.parse(parsed.data.startedAt) - aheadAtStart).toISOString();
  const endedAt = new Date(Date.parse(parsed.data.endedAt) - aheadAtEnd).toISOString();
  const prepared = prepareRunSpec(parsed.data.spec);
  if (!prepared.ok) return refuse(400, prepared.error);
  const named = folderNameFor(prepared.spec);
  // Downloaded into a folder that got another name on this PC meanwhile.
  const folder = await nameNow(named, isFolderHere);
  const settings = await getSettings();
  const spec = await asOnThisPc(folder === named ? prepared.spec : { ...prepared.spec, folder }, folder, settings);
  const runId = runIdFor(id, parsed.data.startedAt, named);
  const before = await getRun(runId);
  // Its file moved on when it arrived the first time; saving the run again would point it at a folder that is gone.
  if (before && isSinglesFolder(folderNameFor(before.spec))) return answer({ runId });
  // What it means for the next update was kept when it was cleared (`rememberAccountsOf`).
  if (!before && status === "arriving" && (await wasClearedArriving(runId))) return answer({ runId });
  const errorKind = status !== "failed" ? undefined : diskFull ? "diskFull" : (before?.errorKind ?? errorKindOf(log ?? ""));
  const run: Run = {
    id: runId,
    spec,
    steps: buildCommand(spec, { mediaRoot: settings.mediaRoot, cookies: settings.cookies }),
    status: status === "arriving" ? "interrupted" : status,
    stepIndex: 0,
    counts,
    phone: true,
    startedAt,
    endedAt,
    ...(errorKind ? { errorKind } : {}),
    ...(storyFailed ? { storyError: before?.storyError ?? errorKindOf(log ?? "") } : {}),
  };
  const lines = (log ?? "").split("\n");
  // As in the queue: every step of the posts got to its end, and what failed on the way is noted down.
  const lists = run.steps.filter((step) => !isStory(step.label)).length;
  if (status === "failed" && !diskFull && !spec.simulate && lists > 0 && lines.filter(isListEnd).length >= lists) run.sawAll = true;
  if ((status === "done" || run.sawAll) && !spec.simulate && !spec.postId && takesPosts(spec) && cutoffSiteOf(spec) !== null) {
    const listed = lines.map(newestListedIn).reduce(minPostId, undefined);
    const newest = listed ?? newestOfPhoneRun(spec, tipForSpec(spec, await readArchiveTip(settings.mediaRoot, folder)), startedAt);
    if (newest) run.newestPostId = newest;
  }
  await saveRun(run);
  if (status !== "arriving") await arrivedAfterAll(runId);
  // A phone may have had no captions to note down, and one from before it did sends none.
  if (status === "arriving") await markWhole(folder, false);
  // The posts TikTok didn't give the phone. The run counts as whole here too, so the PC's updates stop above them.
  if (status !== "arriving" && !spec.simulate && siteKey(spec) === "tiktok") await noteMissedPosts(settings.mediaRoot, folder, missedPostsInLog(log ?? ""), Date.parse(endedAt));
  if (log && !before) await appendLog(runId, log);
  if (status === "done" && mayBeSingle(spec)) {
    const { dropEmptied, settleSingle } = await import("@/server/singles");
    const moved = await settleSingle(run).catch((error: unknown) => {
      console.error("grabberX: could not move a phone's single file to its shared folder.", error);
      return null;
    });
    if (moved !== null) {
      await saveRun({ ...run, spec: { ...spec, folder: moved } });
      await dropEmptied(folder);
    }
  }
  dropCheckResult(folder);
  return answer({ runId });
}

const digits = (max: number) => z.string().regex(/^\d{1,15}$/).transform(Number).pipe(z.number().max(max));
const fileSchema = z.object({
  account: z.string().min(1).max(64),
  path: z.string().min(1).max(1024),
  size: digits(64 * 1024 ** 3),
  /** Unix time in milliseconds. */
  mtime: digits(1e15),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  offset: digits(64 * 1024 ** 3),
  entry: z.string().min(1).max(1024).optional(),
});

/** The most one request may carry. A bigger file comes in parts, so a lost connection costs one part. */
export const PHONE_PART_BYTES = 8 * 1024 * 1024;

async function sha256Of(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

const sizeOf = async (path: string) => (await stat(path).catch(() => null))?.size ?? null;

/** The archive is gallery-dl's, and this is its own statement: made when missing, and a known entry is left as it is. */
function addToArchive(file: string, entry: string): void {
  const db = new DatabaseSync(file, { timeout: 30_000 });
  try {
    db.exec("CREATE TABLE IF NOT EXISTS archive (entry TEXT PRIMARY KEY) WITHOUT ROWID");
    db.prepare("INSERT OR IGNORE INTO archive (entry) VALUES (?)").run(entry);
  } finally {
    db.close();
  }
}

/** Has the PC's next updates of a TikTok account try these posts again (`grabberx_tiktok.py`, ADR-51). */
async function noteMissedPosts(mediaRoot: string, folder: string, ids: readonly string[], at: number): Promise<void> {
  const file = join(resolveAccountDir(mediaRoot, folder), "archive.sqlite3");
  // Without an archive nothing is here that an update could stop at.
  if (ids.length === 0 || (await archiveStamp(file)) === null) return;
  const known = readAllArchiveEntries(file);
  for (const entry of ids.flatMap((id) => missedPostEntries(id, at, known))) addToArchive(file, entry);
}

async function archiveHas(file: string, entry: string): Promise<boolean> {
  if ((await archiveStamp(file)) === null) return false;
  const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
  try {
    return db.prepare("SELECT 1 FROM archive WHERE entry = ? LIMIT 1").get(entry) !== undefined;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

/**
 * Takes one part of a file. Answers `have`, how much of it is here, until the last part; then checks the whole of it and
 * moves it into the library. A file already in the library is never replaced, and one whose entry is in the archive but
 * which is gone was deleted here, so it doesn't come back.
 */
export async function receivePhoneFile(query: URLSearchParams, req: IncomingMessage): Promise<Answer<PhoneFileAnswer>> {
  const parsed = fileSchema.safeParse(Object.fromEntries(query));
  if (!parsed.success) return refuse(400, "That file wasn't valid.");
  const { path, size, mtime, sha256, offset, entry } = parsed.data;
  const problem = folderProblem(parsed.data.account);
  if (problem) return refuse(400, problem);
  const account = await nameNow(parsed.data.account, isFolderHere);
  if (mediaKindOf(path) === null || size === 0) return refuse(400, "That isn't a media file.");
  await runQueue.whenReady();
  if (runQueue.list().some((run) => run.status !== "queued" && folderKey(folderNameFor(run.spec)) === folderKey(account))) {
    return refuse(409, `The PC is downloading ${account}. Its files are sent after that.`);
  }
  const { mediaRoot, minFreeGB } = await getSettings();
  const dir = resolveAccountDir(mediaRoot, account);
  const archive = join(dir, "archive.sqlite3");
  // Beside the account's files, so the last step is a rename on one disk.
  const parts = join(dir, WORKER_PARTS_DIR);
  const part = join(parts, `phone-${sha256}.part`);
  const isFull = async () => {
    const free = await freeGB(mediaRoot);
    return free !== null && free < Math.max(minFreeGB, (size - offset) / 1024 ** 3 + 0.1);
  };
  const full = () => refuse(507, "The PC's disk is almost full.");
  let made = false;
  const release = claimForPhone(account);
  if (!release) return refuse(409, `${account} is busy on the PC. Try again in a moment.`);
  try {
    // Before the folder is made: a file that is refused must not leave an empty account behind.
    parseRelativePath(path);
    if (!(await isFolderHere(account)) && (await isFull())) return full();
    made = (await mkdir(dir, { recursive: true })) !== undefined;
    const target = await mediaTargetPath(account, path);
    const there = await sizeOf(target);
    if (there !== null) {
      // The same picture, or another one by this name: either way the PC's stays.
      const same = there === size && (await sha256Of(target)) === sha256;
      if (entry) addToArchive(archive, entry);
      return answer({ done: true, result: same ? "had" : "kept" });
    }
    if (entry && (await archiveHas(archive, entry))) return answer({ done: true, result: "deleted" });

    if (await isFull()) return full();

    await mkdir(parts, { recursive: true });
    const have = (await sizeOf(part)) ?? 0;
    if (offset !== have) {
      // More than the whole file is debris; anything less is where the phone goes on from.
      if (have > size) await unlink(part);
      return answer({ done: false, have: have > size ? 0 : have });
    }
    const now = await appendBody(part, have, req, Math.min(PHONE_PART_BYTES, size - offset));
    if (now === null) return refuse(413, "That part was too large.");
    if (now < size) return answer({ done: false, have: now });

    if ((await sha256Of(part)) !== sha256) {
      await unlink(part);
      return refuse(422, "That file arrived damaged. It will be sent again.");
    }
    const time = new Date(mtime);
    await utimes(part, time, time);
    await mkdir(dirname(target), { recursive: true });
    await moveNew(part, target);
    // Last: an entry without its file would keep the PC from ever downloading it.
    if (entry) addToArchive(archive, entry);
    invalidateMediaPathCache();
    invalidateAccountStats(account);
    folderChanged(dir);
    return answer({ done: true, result: "added" });
  } catch (error) {
    if (error instanceof MediaPathError) return refuse(400, error.message);
    throw error;
  } finally {
    if ((await sizeOf(part).catch(() => null)) === 0) await unlink(part).catch(() => undefined);
    // Neither goes while anything is in it.
    await rmdir(parts).catch(() => undefined);
    if (made) await rmdir(dir).catch(() => undefined);
    release();
  }
}

/** Adds the request's body to the part, which holds `have` bytes. Returns its new size, or null when the body was bigger than `room`. */
async function appendBody(part: string, have: number, req: IncomingMessage, room: number): Promise<number | null> {
  // Not "a": Windows won't let a file opened to append be cut shorter.
  const file = await open(part, constants.O_RDWR | constants.O_CREAT);
  try {
    let size = have;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      if (size + chunk.length - have > room) {
        await file.truncate(have);
        return null;
      }
      await file.write(chunk, 0, chunk.length, size);
      size += chunk.length;
    }
    await file.sync();
    return size;
  } finally {
    await file.close();
  }
}

/** Moves a file to a place nothing is at. Windows' rename would replace what came there meanwhile. */
async function moveNew(from: string, to: string): Promise<void> {
  if ((await sizeOf(to)) !== null) return unlink(from);
  try {
    await rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    await copyFile(from, to);
    await unlink(from);
  }
}

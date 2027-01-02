import "server-only";
import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rmdir, stat, unlink, utimes } from "node:fs/promises";
import { extname, join } from "node:path";
import { z } from "zod";
import { WORKER_PARTS_DIR } from "@grabberx/shared/lib/command";
import type { AccountSource } from "@grabberx/shared/lib/gallery";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import type { OwnFileAnswer } from "@grabberx/shared/lib/own-upload";
import { accountBehind, accountIdentity, accountName, OWN_PART_BYTES, ownFileName, ownFileTime } from "@grabberx/shared/lib/own-files";
import { isPostLinkRun } from "@grabberx/shared/lib/shared-link";
import { isSinglesFolder } from "@grabberx/shared/lib/singles";
import { folderNameFor, followLink, validateAccount } from "@grabberx/shared/lib/sites";
import { SITE_IDS } from "@grabberx/shared/lib/spec";
import type { ActionResult } from "@grabberx/shared/lib/spec";
import { folderKey } from "@/lib/update-spec";
import { removeEmptiedFolder } from "@/server/account-removal";
import { invalidateArchiveCache, writeArchiveFile } from "@/server/archive";
import { freeGB } from "@/server/disk-space";
import { settleFolderSources } from "@/server/folder-site";
import { retryTransient } from "@/server/fs-retry";
import { startOwnAccount } from "@/server/gallery-state";
import { invalidateAccountStats, listAccounts, resolveFolderLayout } from "@/server/library";
import { claimFolders, claimForPhone } from "@/server/library-commands";
import { invalidateMediaPathCache, mediaTargetPath, MediaPathError } from "@/server/media";
import { dateInside } from "@/server/media-date";
import { readTree } from "@/server/media-tree";
import { openInput } from "@/server/open-link";
import { isReserved, isValidFolderName, resolveAccountDir } from "@/server/paths";
import { nameNow } from "@/server/phone-changes";
import { runQueue } from "@/server/run-queue";
import { globalSingleton } from "@/server/singleton";
import { getSettings, listRuns, retireFolderRuns, updatePausedAccounts } from "@/server/store";
import { dropCheckResult } from "@/server/update-check-store";
import { forgetInCheckHistory } from "@/server/update-priority";
import { folderChanged } from "@/server/warm-signal";

/**
 * Photos and videos of the user's own in the library (ADR-45): a folder they make, with or without an account behind
 * it, and files added to any folder that is here. Everything is copied, and nothing is written to the archive, so an
 * update neither misses a post nor stops early because of an added file.
 */

const folderSchema = z.strictObject({
  folder: z.string().trim().max(200),
  linked: z.strictObject({ site: z.enum(SITE_IDS), account: z.string().trim().max(2048) }).optional(),
});

/** `field`: the account is why, and not the folder. */
export type OwnFolderAnswer = ActionResult<{ folder: string }> | { ok: false; error: string; field: "account" };

/** The account `linked` names, or why no folder can be its. `own` is a folder that may have it already, as it is the one being asked about. */
export async function sourceOf(linked: { site: AccountSource["site"]; account: string }, own?: string): Promise<ActionResult<AccountSource>> {
  const opened = await openInput(linked);
  if (!opened.ok) return opened;
  // A link of a site grabberX knows is that site's account under "Other URL" as well, as `accountIdentity` has it.
  const link = isPostLinkRun(opened.spec) ? null : followLink("x", opened.spec.account);
  const { site, account: raw } = accountBehind(opened.spec.site, opened.spec.account) ?? (link && link.site !== "url" ? link : opened.spec);
  const valid = validateAccount(site, raw);
  if (!valid.ok) return { ok: false, error: valid.message };
  const source = { site, account: valid.account };
  if (isPostLinkRun(source)) return { ok: false, error: "That link is for one post. Enter the account instead." };

  const wanted = accountIdentity(source);
  const [{ mediaRoot }, accounts, runs] = await Promise.all([getSettings(), listAccounts(), listRuns(Number.MAX_SAFE_INTEGER)]);
  const sources = await settleFolderSources(mediaRoot, accounts.map((entry) => entry.folder), runs, { save: false });
  const same = accounts.find((entry) => {
    if (own !== undefined && folderKey(entry.folder) === folderKey(own)) return false;
    const known = sources.get(folderKey(entry.folder))?.source;
    return known?.account !== undefined && accountIdentity(known) === wanted;
  });
  const queued = runQueue.list().find((run) => !run.spec.simulate && !isPostLinkRun(run.spec) && accountIdentity(run.spec) === wanted);
  const taken = same?.folder ?? (queued && folderNameFor(queued.spec));
  if (taken) return { ok: false, error: `${accountName(source)} is already in your library, in "${taken}".${own === undefined ? " Add your files to that folder instead." : ""}` };
  return { ok: true, data: source };
}

export async function createOwnFolder(input: unknown): Promise<OwnFolderAnswer> {
  const parsed = folderSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "That folder couldn't be made." };
  const { folder, linked } = parsed.data;
  if (folder === "") return { ok: false, error: "Enter a folder name." };
  if (!isValidFolderName(folder)) return { ok: false, error: "Folder names can use letters, numbers, dots, dashes and underscores, up to 64 characters." };
  if (isReserved(folder) || isSinglesFolder(folder)) return { ok: false, error: `"${folder}" is used by the app itself. Choose a different folder name.` };
  await runQueue.whenReady();
  const release = claimFolders(folder);
  if (!release) return { ok: false, error: `${folder} is busy. Try again in a moment.` };
  try {
    const { mediaRoot } = await getSettings();
    const dir = resolveAccountDir(mediaRoot, folder);
    const exists = { ok: false, error: `"${folder}" already exists. Choose a different folder name, or add your files to that one.` } as const;
    if ((await lstat(dir).catch(() => null)) || runQueue.findActive(folder)) return exists;
    // In any case: Windows takes "Trip" and "trip" for one folder, and a library can come from a disk that doesn't.
    const here = [...(await readdir(mediaRoot).catch(() => [])), ...(await listAccounts()).map((entry) => entry.folder)];
    if (here.some((name) => name.toLowerCase() === folder.toLowerCase())) return exists;
    const source = linked ? await sourceOf(linked) : undefined;
    if (source && !source.ok) return { ...source, field: "account" };

    await mkdir(dir);
    try {
      // What was kept of a folder of this name that is gone says nothing about this one.
      await retireFolderRuns(folder);
      await startOwnAccount(folder, source?.data);
      await updatePausedAccounts((current) => current.filter((name) => folderKey(name) !== folderKey(folder)));
      await forgetInCheckHistory(folder);
      dropCheckResult(folder);
      // Last: with its archive the folder is an account of the library.
      await writeArchiveFile(join(dir, "archive.sqlite3"), []);
    } catch (error) {
      await rmdir(dir).catch(() => undefined);
      throw error;
    }
    invalidateArchiveCache(mediaRoot, folder);
    invalidateAccountStats(folder);
    folderChanged(dir);
    return { ok: true, data: { folder } };
  } catch (error) {
    console.error(`grabberX: could not make ${folder}.`, error);
    return { ok: false, error: "The folder couldn't be made. Check that the library's drive is there and try again." };
  } finally {
    release();
  }
}

/** Takes back a folder that was made for files of which none arrived. One with a file in it stays. */
export async function discardOwnFolder(folder: string): Promise<void> {
  const { mediaRoot } = await getSettings();
  await rmdir(join(resolveAccountDir(mediaRoot, folder), WORKER_PARTS_DIR)).catch(() => undefined);
  await removeEmptiedFolder(folder);
}

const digits = (max: number) => z.string().regex(/^\d{1,15}$/).transform(Number).pipe(z.number().max(max));
const uploadId = z.string().regex(/^[0-9a-f]{32}$/);
const partSchema = z.object({
  account: z.string().min(1).max(64),
  name: z.string().min(1).max(1024),
  size: digits(64 * 1024 ** 3),
  /** The file's own "modified" time, Unix time in milliseconds. */
  modified: digits(1e15),
  /** Names this one transfer, so two files of the same name never share a part. */
  upload: uploadId,
  offset: digits(64 * 1024 ** 3),
});

const refuse = (status: number, error: string): OwnFileAnswer => ({ ok: false, status, error });

const partOf = (dir: string, upload: string) => join(dir, WORKER_PARTS_DIR, `own-${upload}.part`);
const STALE_MS = 24 * 3600_000;

/** Parts of a window that was closed. */
async function dropStaleParts(dir: string): Promise<void> {
  const parts = join(dir, WORKER_PARTS_DIR);
  for (const name of await readdir(parts).catch(() => [])) {
    if (!name.startsWith("own-")) continue;
    const info = await stat(join(parts, name)).catch(() => null);
    if (info && Date.now() - info.mtimeMs > STALE_MS) await unlink(join(parts, name)).catch(() => undefined);
  }
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Whether the account has the very same file, under any name. */
async function isHere(dir: string, part: string, size: number): Promise<boolean> {
  const { folders } = await readTree(dir);
  const alike = folders.flatMap((folder) => folder.files.filter((file) => file.size === size).map((file) => join(folder.dir, file.name)));
  if (alike.length === 0) return false;
  const wanted = await sha256Of(part);
  for (const path of alike) if ((await sha256Of(path).catch(() => null)) === wanted) return true;
  return false;
}

/** The page's route and the phone gateway can each load their own copy of this module. */
const state = () =>
  globalSingleton("own-files", () => ({
    /** Files that arrived whole, by folder and transfer. The last answer can get lost, and the sender then asks again. */
    arrived: new Map<string, boolean>(),
    lastLayout: null as { dir: string; kind: LayoutKind; until: number } | null,
  }));
const ARRIVED_KEPT = 500;

function remember(transfer: string, added: boolean): OwnFileAnswer {
  const { arrived } = state();
  arrived.set(transfer, added);
  if (arrived.size > ARRIVED_KEPT) arrived.delete(arrived.keys().next().value!);
  return { ok: true, done: true, added };
}

type LayoutKind = Awaited<ReturnType<typeof resolveFolderLayout>>["kind"];
const LAYOUT_MS = 30_000;

/** Kept for a moment: it is found by reading every run record, and hundreds of files can come one after another. */
async function layoutOf(account: string, dir: string): Promise<LayoutKind> {
  const held = state();
  const { lastLayout } = held;
  if (lastLayout?.dir === dir && Date.now() < lastLayout.until) return lastLayout.kind;
  const { kind } = await resolveFolderLayout(account);
  held.lastLayout = { dir, kind, until: Date.now() + LAYOUT_MS };
  return kind;
}

/** Where the folder keeps such a file, by the layout its downloads have. */
async function placeOf(account: string, dir: string, name: string, time: number): Promise<string> {
  const kind = await layoutOf(account, dir);
  const date = new Date(time);
  if (kind === "flat") return "";
  if (kind === "byMonth") return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}/`;
  if (mediaKindOf(name) === "video") return "Video/";
  return kind === "byTypeYear" ? `Image/${date.getFullYear()}/` : "Image/";
}

async function freeTarget(account: string, place: string, name: string): Promise<string> {
  const extension = extname(name);
  const base = name.slice(0, name.length - extension.length);
  for (let at = 1; ; at += 1) {
    const target = await mediaTargetPath(account, `${place}${at === 1 ? name : `${base} (${at})${extension}`}`);
    if (!(await lstat(target).catch(() => null))) return target;
  }
}

/** Takes one part of a file. Answers how much of it is here until the last part, which puts it into the library. */
export async function receiveOwnFile(query: URLSearchParams, body: Uint8Array): Promise<OwnFileAnswer> {
  const parsed = partSchema.safeParse(Object.fromEntries(query));
  if (!parsed.success) return refuse(400, "That file wasn't valid.");
  const { name: given, size, modified, upload, offset } = parsed.data;
  const name = ownFileName(given);
  if (name === null || size === 0) return refuse(400, "That isn't a photo or video grabberX can show.");
  if (body.length > OWN_PART_BYTES || offset + body.length > size) return refuse(413, "That part was too large.");
  if (!isValidFolderName(parsed.data.account) || isReserved(parsed.data.account)) return refuse(404, "That folder isn't in the library.");
  const root = (await getSettings()).mediaRoot;
  // A phone may still send to a folder that got another name here.
  const account = await nameNow(parsed.data.account, async (folder) => (await stat(resolveAccountDir(root, folder)).catch(() => null))?.isDirectory() === true);
  const transfer = `${folderKey(account)}/${upload}`;
  const before = state().arrived.get(transfer);
  if (before !== undefined) return { ok: true, done: true, added: before };
  await runQueue.whenReady();
  // Stopping a download clears its unfinished files, and these would go with them.
  if (runQueue.findActive(account)) return refuse(409, `${account} is downloading. Add your files when it has finished.`);
  const { mediaRoot, minFreeGB } = await getSettings();
  const dir = resolveAccountDir(mediaRoot, account);
  const release = claimForPhone(account);
  if (!release) return { ok: false, status: 409, error: `${account} is busy. Try again in a moment.`, busy: true };
  const part = partOf(dir, upload);
  try {
    if (!(await lstat(join(dir, "archive.sqlite3")).catch(() => null))?.isFile()) return refuse(404, "That folder isn't in the library.");
    if (offset === 0) await dropStaleParts(dir);
    const free = await freeGB(mediaRoot);
    if (free !== null && free < Math.max(minFreeGB, (size - offset) / 1024 ** 3 + 0.1)) return refuse(507, "The library's drive is almost full.");

    await mkdir(join(dir, WORKER_PARTS_DIR), { recursive: true });
    const have = (await stat(part).catch(() => null))?.size ?? 0;
    // Sent again after an answer that got lost: go on from what is here.
    if (offset !== have) return { ok: true, done: false, have };
    const file = await open(part, constants.O_RDWR | constants.O_CREAT);
    try {
      await file.write(body, 0, body.length, have);
      if (have + body.length < size) return { ok: true, done: false, have: have + body.length };
      await file.sync();
    } finally {
      await file.close();
    }

    if (await isHere(dir, part, size)) {
      await unlink(part);
      return remember(transfer, false);
    }
    // Read under its real extension, which says what kind of file it is.
    const ready = `${part.slice(0, -".part".length)}${extname(name)}`;
    await retryTransient(() => rename(part, ready), { attempts: 3, delayMs: 150 });
    try {
      const time = ownFileTime(await dateInside(ready), modified, Date.now());
      await utimes(ready, new Date(time), new Date(time));
      const target = await freeTarget(account, await placeOf(account, dir, name, time), name);
      await mkdir(join(target, ".."), { recursive: true });
      await retryTransient(() => rename(ready, target), { attempts: 3, delayMs: 150 });
    } catch (error) {
      await unlink(ready).catch(() => undefined);
      throw error;
    }
    invalidateMediaPathCache();
    invalidateAccountStats(account);
    folderChanged(dir);
    return remember(transfer, true);
  } catch (error) {
    if (error instanceof MediaPathError) return refuse(error.status, error.message);
    console.error(`grabberX: could not add a file to ${account}.`, error);
    return refuse(500, "The file couldn't be saved. Try again.");
  } finally {
    await rmdir(join(dir, WORKER_PARTS_DIR)).catch(() => undefined);
    release();
  }
}

/** The user stopped: the half file goes. */
export async function dropOwnFile(query: URLSearchParams): Promise<void> {
  const parsed = partSchema.pick({ account: true, upload: true }).safeParse(Object.fromEntries(query));
  if (!parsed.success || !isValidFolderName(parsed.data.account) || isReserved(parsed.data.account)) return;
  const dir = resolveAccountDir((await getSettings()).mediaRoot, parsed.data.account);
  await unlink(partOf(dir, parsed.data.upload)).catch(() => undefined);
  await rmdir(join(dir, WORKER_PARTS_DIR)).catch(() => undefined);
}

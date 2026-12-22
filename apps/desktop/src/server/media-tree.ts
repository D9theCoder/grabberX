import "server-only";
import { createHash } from "node:crypto";
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import type { MediaKind } from "@grabberx/shared/lib/media-types";
import { folderKey } from "@/lib/update-spec";
import { isSettled } from "@/server/fs-stamp";
import { statAll } from "@/server/media";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, readJson, writeAtomic } from "@/server/store";

/**
 * Every account's folders and media files, read once and shared by the gallery, the counts and the thumbnail warmer.
 * A folder whose modified time is unchanged has the same files, so only folders that changed are listed again, and
 * in those only files not seen before are asked for their size. The result is kept in `walks/`, one file per account.
 */

export interface TreeFile {
  name: string;
  size: number;
  mtimeMs: number;
  addedAt: number;
  kind: MediaKind;
}

interface Listing {
  mtimeMs: number;
  /** The change was old enough when it was read for the next one to show. */
  settled: boolean;
  dirs: string[];
  files: TreeFile[];
  described: string[];
  /** When it was last checked, and when every file in it was last asked for its size. 0: before this start. */
  at: number;
  sizedAt: number;
}

export interface TreeFolder {
  dir: string;
  /** "" for the account folder itself, else "Image/2025/". */
  prefix: string;
  files: readonly TreeFile[];
  /** The files gallery-dl wrote a metadata file for, which is named after each with ".json" added. */
  described: readonly string[];
}

/** Subfolders before the folder that holds them. The same object as last time while nothing changed. */
export interface Tree {
  folders: readonly TreeFolder[];
}

interface Account {
  listings: Map<string, Listing>;
  tree: Tree | null;
  reading: Promise<Tree> | null;
  next: Promise<Tree> | null;
  saveTimer?: NodeJS.Timeout;
}

/** A file replaced under its own name keeps its old size this long at most, unless the user refreshes. */
const RESIZE_AFTER_MS = 10 * 60_000;
/** A download changes its folder all the time, and a big account's listing is megabytes. */
const SAVE_DELAY_MS = 10_000;
const VERSION = 2;

const state = () => globalSingleton("media-tree", () => ({ accounts: new Map<string, Promise<Account>>(), since: 0 }));
const treeFile = (root: string) => join(gatherHome(), "walks", `${createHash("sha1").update(folderKey(root)).digest("hex")}.json`);

const mtimeMsOrZero = async (path: string) => (await stat(path).catch(() => null))?.mtimeMs ?? 0;

function accountOf(root: string): Promise<Account> {
  const { accounts } = state();
  const key = folderKey(root);
  let account = accounts.get(key);
  if (!account) accounts.set(key, (account = load(root)));
  return account;
}

async function load(root: string): Promise<Account> {
  const saved = (await readJson(treeFile(root))) as { v: number; root: string; listings: [string, number, string[], TreeFile[], string[]][] } | undefined;
  const listings = new Map<string, Listing>();
  if (saved?.v === VERSION && saved.root === root && Array.isArray(saved.listings)) {
    for (const [prefix, mtimeMs, dirs, files, described] of saved.listings) listings.set(prefix, { mtimeMs, settled: true, dirs, files, described, at: 0, sizedAt: 0 });
  }
  return { listings, tree: null, reading: null, next: null };
}

function saveLater(root: string, account: Account): void {
  account.saveTimer ??= setTimeout(() => {
    account.saveTimer = undefined;
    const listings = [...account.listings].filter(([, listing]) => listing.settled).map(([prefix, { mtimeMs, dirs, files, described }]) => [prefix, mtimeMs, dirs, files, described]);
    writeAtomic(treeFile(root), JSON.stringify({ v: VERSION, root, listings })).catch((error: unknown) => {
      console.warn("grabberX: could not save a folder listing.", error);
    });
  }, SAVE_DELAY_MS);
  account.saveTimer.unref?.();
}

async function list(dir: string, mtimeMs: number, before: Listing | undefined, since: number): Promise<Listing> {
  const at = Date.now();
  const sizedAt = before && before.sizedAt >= since && at - before.sizedAt < RESIZE_AFTER_MS ? before.sizedAt : at;
  const known = new Map(sizedAt === at ? [] : before!.files.map((file) => [file.name, file]));
  const dirs: string[] = [];
  const notes = new Set<string>();
  const found: { name: string; kind: MediaKind }[] = [];
  // Links and junctions are neither files nor directories to a Dirent, so the recursion never follows one.
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (entry.name.startsWith(".")) continue;
    if (entry.isDirectory()) dirs.push(entry.name);
    if (entry.name.endsWith(".json") && entry.isFile()) notes.add(entry.name.slice(0, -".json".length));
    const kind = entry.isFile() ? mediaKindOf(entry.name) : null;
    if (kind) found.push({ name: entry.name, kind });
  }
  const fresh = found.filter(({ name }) => !known.has(name));
  const infos = await statAll(fresh.map(({ name }) => join(dir, name)));
  fresh.forEach(({ name, kind }, index) => {
    const info = infos[index];
    if (info) known.set(name, { name, size: info.size, mtimeMs: info.mtimeMs, addedAt: info.birthtimeMs || info.mtimeMs, kind });
  });
  const files = found.flatMap(({ name }) => known.get(name) ?? []);
  const described = files.filter(({ name }) => notes.has(name)).map(({ name }) => name);
  return { mtimeMs, settled: isSettled(mtimeMs, at), dirs, files, described, at, sizedAt };
}

async function read(root: string, account: Account): Promise<Tree> {
  const { since } = state();
  const folders: TreeFolder[] = [];
  const seen = new Set<string>();
  let changed = account.tree === null;
  let unsaved = false;

  const visit = async (dir: string, prefix: string): Promise<TreeFolder[]> => {
    seen.add(prefix);
    const before = account.listings.get(prefix);
    const mtimeMs = await mtimeMsOrZero(dir);
    let listing = before;
    if (!before || before.mtimeMs !== mtimeMs || !before.settled || before.at < since) {
      listing = await list(dir, mtimeMs, before, since);
      account.listings.set(prefix, listing);
      if (!before || !sameFiles(before, listing)) changed = true;
      unsaved = true;
    }
    const below = await Promise.all(listing!.dirs.map((name) => visit(join(dir, name), `${prefix}${name}/`)));
    return [...below.flat(), { dir, prefix, files: listing!.files, described: listing!.described }];
  };

  folders.push(...(await visit(root, "")));
  for (const prefix of [...account.listings.keys()]) {
    if (seen.has(prefix)) continue;
    account.listings.delete(prefix);
    changed = unsaved = true;
  }
  if (unsaved) saveLater(root, account);
  if (changed) account.tree = { folders };
  return account.tree!;
}

function sameFiles(a: Listing, b: Listing): boolean {
  return (
    a.files.length === b.files.length &&
    a.dirs.length === b.dirs.length &&
    a.described.length === b.described.length &&
    a.dirs.every((name, index) => name === b.dirs[index]) &&
    a.files.every((file, index) => {
      const other = b.files[index]!;
      return file === other || (file.name === other.name && file.size === other.size && file.mtimeMs === other.mtimeMs && file.addedAt === other.addedAt);
    })
  );
}

/**
 * The account's folders as they are now. A look that is under way may have passed the folder that just changed, so a
 * call that finds one waits for the next; calls that wait share it.
 */
export async function readTree(root: string): Promise<Tree> {
  const account = await accountOf(root);
  if (account.reading) return (account.next ??= account.reading.catch(() => {}).then(() => {
    account.next = null;
    return readTree(root);
  }));
  account.reading = read(root, account).finally(() => {
    account.reading = null;
  });
  return account.reading;
}

/** Drops what is kept in memory for an account folder that has gone, so a long session doesn't hold every deleted one. */
export async function forgetTree(root: string): Promise<void> {
  const { accounts } = state();
  const key = folderKey(root);
  const account = accounts.get(key);
  if (!account) return;
  accounts.delete(key);
  clearTimeout((await account.catch(() => null))?.saveTimer);
}

/** Every file of this account is asked for its size again the next time it is read. */
export async function forgetSizes(root: string): Promise<void> {
  const account = await state().accounts.get(folderKey(root));
  for (const listing of account?.listings.values() ?? []) Object.assign(listing, { settled: false, sizedAt: 0 });
}

/** The user asked for a refresh: every folder and file is read again the next time it is needed. */
export function forgetTrees(): void {
  // A look in this same millisecond may have come before the change the user is after, so it counts as too old as well.
  state().since = Date.now() + 1;
}

/** A renamed account keeps its listing: the files did not change, only the folder above them. */
export async function moveTree(from: string, to: string): Promise<void> {
  const { accounts } = state();
  const account = await accountOf(from);
  clearTimeout(account.saveTimer);
  accounts.delete(folderKey(from));
  const moved: Account = { listings: account.listings, tree: null, reading: null, next: null };
  accounts.set(folderKey(to), Promise.resolve(moved));
  if (folderKey(from) !== folderKey(to)) await rm(treeFile(from), { force: true });
  saveLater(to, moved);
}

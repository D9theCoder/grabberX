import "server-only";
import { readFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import type { AccountMarks, ResumePoint } from "@grabberx/shared/lib/gallery";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { folderKey } from "@/lib/update-spec";
import { retryTransient } from "@/server/fs-retry";
import { fileStamp, isSettled } from "@/server/fs-stamp";
import { serial } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, writeJson } from "@/server/store";
import { notifySyncChange } from "@/server/sync-bus";

/** Favorites, seen markers and video resume points, kept in the app's state folder; never in media folders. */

const RESUME_MIN_SECONDS = 5;
const RESUME_END_FRACTION = 0.95;
const SITES: readonly SiteId[] = ["x", "instagram", "bluesky", "pixiv", "reddit", "url"];

interface Account {
  seenAt?: number;
  openedAt?: number;
  site?: SiteId;
  favorites: Set<string>;
  resume: Map<string, ResumePoint>;
}

interface State {
  /** The `seenAt` of every account never marked, so an existing library is not all new. */
  baseline: number;
  /** Maps, not objects: "constructor" and "__proto__" are valid folder names. */
  accounts: Map<string, Account>;
}

type ReadResult = { kind: "ok"; state: State } | { kind: "missing" } | { kind: "corrupt" };

// Next can load this module in more than one chunk; one chain keeps two copies from overwriting each other.
const shared = () =>
  globalSingleton("gallery-state", () => ({
    chain: serial(),
    /** The parsed file, kept until it changes. Readers only: a change always starts from a fresh read. */
    cached: null as { stamp: string; state: State } | null,
  }));

const stateFile = () => join(gatherHome(), "gallery.json");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const emptyAccount = (): Account => ({ favorites: new Set(), resume: new Map() });
const emptyState = (): State => ({ baseline: Date.now(), accounts: new Map() });

function parseAccount(value: Record<string, unknown>): Account {
  const account = emptyAccount();
  if (isTime(value.seenAt)) account.seenAt = value.seenAt;
  if (isTime(value.openedAt)) account.openedAt = value.openedAt;
  const site = SITES.find((known) => known === value.site);
  if (site) account.site = site;
  if (Array.isArray(value.favorites)) {
    for (const key of value.favorites) if (typeof key === "string") account.favorites.add(key);
  }
  if (isRecord(value.resume)) {
    for (const [path, point] of Object.entries(value.resume)) {
      if (isRecord(point) && isTime(point.position) && isTime(point.duration)) {
        account.resume.set(path, { position: point.position, duration: point.duration });
      }
    }
  }
  return account;
}

/** Throws only when the file exists but can't be read, so a passing lock is never mistaken for an empty file. */
async function readState(): Promise<ReadResult> {
  let raw: string;
  try {
    raw = await retryTransient(() => readFile(stateFile(), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
    throw error;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { kind: "corrupt" };
  }
  if (!isRecord(json) || !isTime(json.baseline) || !isRecord(json.accounts)) return { kind: "corrupt" };
  const accounts = new Map<string, Account>();
  for (const [key, value] of Object.entries(json.accounts)) {
    if (isRecord(value)) accounts.set(key, parseAccount(value));
  }
  return { kind: "ok", state: { baseline: json.baseline, accounts } };
}

async function writeState(state: State): Promise<void> {
  const accounts = Object.fromEntries(
    [...state.accounts].map(([key, { seenAt, openedAt, site, favorites, resume }]) => [
      key,
      // JSON leaves out what is undefined.
      { seenAt, openedAt, site, favorites: [...favorites], resume: Object.fromEntries(resume) },
    ]),
  );
  const file = stateFile();
  shared().cached = null;
  await writeJson(file, { baseline: state.baseline, accounts });
  reading = null;
  const info = await stat(file).catch(() => null);
  shared().cached = info && isSettled(info.mtimeMs, Date.now()) ? { stamp: fileStamp(file, info), state } : null;
}

async function readCached(): Promise<ReadResult> {
  const file = stateFile();
  const info = await stat(file).catch(() => null);
  const stamp = info ? fileStamp(file, info) : null;
  const { cached } = shared();
  if (cached && cached.stamp === stamp) return { kind: "ok", state: cached.state };
  const readAt = Date.now();
  const read = await readState();
  if (read.kind === "ok" && info && stamp && isSettled(info.mtimeMs, readAt)) shared().cached = { stamp, state: read.state };
  return read;
}

// The Library asks about every account at once; they share one read of the file.
let reading: Promise<ReadResult> | null = null;

function readShared(): Promise<ReadResult> {
  reading ??= readCached().finally(() => {
    reading = null;
  });
  return reading;
}

/** Applies a change and saves it. `change` returns false when there is nothing new to write. */
function update(change: (state: State) => boolean, { notify = true } = {}): Promise<void> {
  return shared().chain(async () => {
    const read = await readState();
    // Kept aside rather than overwritten: it may hold favorites worth recovering by hand.
    if (read.kind === "corrupt") await rename(stateFile(), `${stateFile()}.corrupt-${Date.now()}`);
    const state = read.kind === "ok" ? read.state : emptyState();
    const changed = change(state);
    if (!changed && read.kind === "ok") return;
    await writeState(state);
    if (changed && notify) notifySyncChange();
  });
}

function accountOf(state: State, account: string): Account {
  const key = folderKey(account);
  let entry = state.accounts.get(key);
  if (!entry) state.accounts.set(key, (entry = emptyAccount()));
  return entry;
}

/** Never throws: an unreadable file reads as no marks, so a page still renders. */
async function load({ save = true } = {}): Promise<State> {
  try {
    let read = await readShared();
    if (read.kind === "missing" && save) {
      // The baseline has to be on disk at once, or it would move on every render and nothing would ever be new.
      await update(() => false);
      read = await readState();
    }
    if (read.kind === "ok") return read.state;
    if (read.kind === "corrupt") console.warn("grabberX: ignoring an unreadable gallery.json.");
  } catch (error) {
    console.warn("grabberX: could not read gallery.json.", error);
  }
  return emptyState();
}

function marksOf(state: State, account: string): AccountMarks {
  const entry = state.accounts.get(folderKey(account));
  return {
    seenAt: entry?.seenAt ?? state.baseline,
    ...(entry?.openedAt === undefined ? {} : { openedAt: entry.openedAt }),
    ...(entry?.site === undefined ? {} : { site: entry.site }),
    favorites: entry ? [...entry.favorites] : [],
    resume: entry ? Object.fromEntries(entry.resume) : {},
  };
}

export async function getAccountMarks(account: string): Promise<AccountMarks> {
  return marksOf(await load(), account);
}

/** For the phone's pages and the offline index, which must never write. */
export async function peekAccountMarks(account: string): Promise<AccountMarks> {
  return marksOf(await load({ save: false }), account);
}

/**
 * The site the account's files came from. Run history is pruned, and without the site a favorite or a stacked
 * post would change identity, so what history says is remembered for when it can't say any more.
 */
export async function accountSite(account: string, fromHistory: SiteId | undefined): Promise<SiteId | undefined> {
  const stored = (await load()).accounts.get(folderKey(account))?.site;
  if (!fromHistory || fromHistory === stored) return fromHistory ?? stored;
  await update((state) => {
    accountOf(state, account).site = fromHistory;
    return true;
  }).catch((error: unknown) => console.warn("grabberX: could not remember an account's site.", error));
  return fromHistory;
}

export function setFavorites(account: string, keys: readonly string[], on: boolean): Promise<void> {
  return update((state) => {
    const { favorites } = accountOf(state, account);
    const before = favorites.size;
    for (const key of keys) {
      if (on) favorites.add(key);
      else favorites.delete(key);
    }
    return favorites.size !== before;
  });
}

export function markSeen(account: string, at: number = Date.now()): Promise<void> {
  return update((state) => {
    accountOf(state, account).seenAt = at;
    return true;
  });
}

export function recordOpened(account: string, at: number = Date.now()): Promise<void> {
  return update(
    (state) => {
      accountOf(state, account).openedAt = at;
      return true;
    },
    { notify: false },
  );
}

/** A position in the first seconds or near the end clears the resume point instead. */
export async function saveResume(account: string, path: string, position: number, duration: number): Promise<void> {
  if (!Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0) return;
  const clear = position < RESUME_MIN_SECONDS || position > duration * RESUME_END_FRACTION;
  await update(
    (state) => {
      if (clear) return state.accounts.get(folderKey(account))?.resume.delete(path) ?? false;
      accountOf(state, account).resume.set(path, { position, duration });
      return true;
    },
    { notify: false },
  );
}

/** How long a deleted file's own favorite and resume point are kept for an undo. */
const FORGOTTEN_KEEP_MS = 30 * 60_000;

/** What `forgetFile` took, by account and path, so restoring the file from the Recycle Bin can put it back. */
const forgotten = () =>
  globalSingleton("gallery-state.forgotten", () => new Map<string, { at: number; favorite: boolean; resume?: ResumePoint }>());
const forgottenKey = (account: string, path: string) => `${folderKey(account)}\0${path}`;

export function forgetFile(account: string, path: string): Promise<void> {
  return update((state) => {
    const entry = state.accounts.get(folderKey(account));
    if (!entry) return false;
    const resume = entry.resume.get(path);
    const resumed = entry.resume.delete(path);
    // A post-id key stays: the post's other files may still be there. A path key belongs to this file alone.
    const favorite = entry.favorites.delete(path);
    if (favorite || resumed) {
      const kept = forgotten();
      const now = Date.now();
      for (const [key, value] of kept) if (now - value.at > FORGOTTEN_KEEP_MS) kept.delete(key);
      kept.set(forgottenKey(account, path), { at: now, favorite, ...(resume ? { resume } : {}) });
    }
    return favorite || resumed;
  });
}

/** Puts back what deleting a file took from its marks, after the file came back from the Recycle Bin. */
export function rememberFile(account: string, path: string): Promise<void> {
  const key = forgottenKey(account, path);
  const kept = forgotten().get(key);
  forgotten().delete(key);
  if (!kept || Date.now() - kept.at > FORGOTTEN_KEEP_MS) return Promise.resolve();
  return update((state) => {
    const entry = accountOf(state, account);
    if (kept.favorite) entry.favorites.add(path);
    if (kept.resume) entry.resume.set(path, kept.resume);
    return true;
  });
}

export function renameAccountState(from: string, to: string): Promise<void> {
  return update((state) => {
    const fromKey = folderKey(from);
    const toKey = folderKey(to);
    if (fromKey === toKey) return false;
    const entry = state.accounts.get(fromKey);
    // Anything already under the target name belongs to a folder that no longer exists.
    const stale = state.accounts.delete(toKey);
    if (!entry) return stale;
    state.accounts.delete(fromKey);
    state.accounts.set(toKey, entry);
    return true;
  });
}

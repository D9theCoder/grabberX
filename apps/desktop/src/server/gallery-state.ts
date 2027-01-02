import "server-only";
import { randomBytes } from "node:crypto";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { addAlbumPosts, ALBUM_POSTS_MAX, albumName, ALBUMS_MAX, isAlbumId, removeAlbumPosts, sameAlbumName } from "@grabberx/shared/lib/albums";
import type { Album, AlbumPost, AlbumSummary } from "@grabberx/shared/lib/albums";
import { postKeyOf } from "@grabberx/shared/lib/gallery";
import type { AccountMarks, AccountSource, HistoryGap, ResumePoint } from "@grabberx/shared/lib/gallery";
import { CONTENT, SITE_IDS } from "@grabberx/shared/lib/spec";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { ACCOUNT_ID } from "@grabberx/shared/lib/account-id";
import { modernSource } from "@grabberx/shared/lib/tiktok";
import { parseViewScore, viewed } from "@grabberx/shared/lib/view-score";
import { updateLimitSchema } from "@grabberx/shared/lib/update-limits";
import { isSameTake, MEDIA } from "@grabberx/shared/lib/update-take";
import type { SavedTake } from "@grabberx/shared/lib/update-take";
import type { ViewScore } from "@grabberx/shared/lib/view-score";
import type { ImportedMarks } from "@/lib/marks-import";
import { folderKey } from "@/lib/update-spec";
import { readText, statOf } from "@/server/fs-retry";
import { fileStamp, isSettled } from "@/server/fs-stamp";
import { keepDailyCopy, newestCopy } from "@/server/gallery-backup";
import { serial } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, writeJson } from "@/server/store";
import { notifySyncChange } from "@/server/sync-bus";

/** Favorites, seen markers and video resume points, kept in the app's state folder; never in media folders. */

const RESUME_MIN_SECONDS = 5;
const RESUME_END_FRACTION = 0.95;

interface Account {
  seenAt?: number;
  /** Posts seen one by one, by key, and when. Emptied when the whole account is marked seen. */
  seenPosts: Map<string, number>;
  openedAt?: number;
  /** How much it is looked at, for "Most viewed". */
  views?: ViewScore;
  site?: SiteId;
  source?: AccountSource;
  take?: SavedTake;
  gap?: HistoryGap;
  own?: true;
  favorites: Set<string>;
  resume: Map<string, ResumePoint>;
}

interface State {
  /** The `seenAt` of every account never marked, so an existing library is not all new. */
  baseline: number;
  /** Maps, not objects: "constructor" and "__proto__" are valid folder names. */
  accounts: Map<string, Account>;
  /** The user's own albums, in the order they were made. */
  albums: Album[];
}

type ReadResult = { kind: "ok"; state: State } | { kind: "missing" } | { kind: "corrupt" };

// Next can load this module in more than one chunk; one chain keeps two copies from overwriting each other.
const shared = () =>
  globalSingleton("gallery-state", () => ({
    chain: serial(),
    /** The parsed file, kept until it changes. Readers only: a change always starts from a fresh read. */
    cached: null as { stamp: string; state: State } | null,
    /** The Library asks about every account at once; they share one read of the file. */
    reading: null as Promise<ReadResult> | null,
    /** Goes up around every write, so a read that overlapped one keeps its answer to itself. */
    writes: 0,
  }));

const stateFile = () => join(gatherHome(), "gallery.json");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const emptyAccount = (): Account => ({ seenPosts: new Map(), favorites: new Set(), resume: new Map() });
const emptyState = (): State => ({ baseline: Date.now(), accounts: new Map(), albums: [] });

function parseAlbums(value: unknown): Album[] {
  if (!Array.isArray(value)) return [];
  const albums: Album[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || !isAlbumId(raw.id) || albums.some((album) => album.id === raw.id)) continue;
    const name = albumName(raw.name);
    if (!name.ok) continue;
    const posts = Array.isArray(raw.posts)
      ? raw.posts
          .filter((post): post is AlbumPost => isRecord(post) && typeof post.account === "string" && typeof post.key === "string")
          .slice(0, ALBUM_POSTS_MAX)
          .map(({ account, key }) => ({ account, key }))
      : [];
    albums.push({ id: raw.id, name: name.name, createdAt: isTime(raw.createdAt) ? raw.createdAt : 0, posts });
    if (albums.length === ALBUMS_MAX) break;
  }
  return albums;
}

function parseSource(value: unknown): AccountSource | undefined {
  if (!isRecord(value)) return undefined;
  const site = SITE_IDS.find((known) => known === value.site);
  if (!site) return undefined;
  if (typeof value.account !== "string" || value.account === "") return { site };
  return {
    ...modernSource({ site, account: value.account }),
    ...(typeof value.id === "string" && ACCOUNT_ID.test(value.id) ? { id: value.id } : {}),
    ...(isTime(value.at) ? { at: value.at } : {}),
  };
}

function parseTake(value: unknown): SavedTake | undefined {
  if (!isRecord(value) || !isTime(value.at) || !Array.isArray(value.content)) return undefined;
  const { content: said, at } = value as { content: unknown[]; at: number };
  const content = CONTENT.filter((kind) => said.includes(kind));
  const media = MEDIA.find((kind) => kind === value.media);
  const limit = updateLimitSchema.safeParse(value.limit);
  return content.length > 0 && media ? { content, media, at, ...(limit.success ? { limit: limit.data } : {}) } : undefined;
}

function parseGap(value: unknown): HistoryGap | undefined {
  if (!isRecord(value) || typeof value.at !== "string") return undefined;
  return typeof value.since === "string" && /^\d+$/.test(value.since) ? { at: value.at, since: value.since } : { at: value.at };
}

function parseAccount(value: Record<string, unknown>): Account {
  const account = emptyAccount();
  if (isTime(value.seenAt)) account.seenAt = value.seenAt;
  if (isTime(value.openedAt)) account.openedAt = value.openedAt;
  const views = parseViewScore(value.views);
  if (views) account.views = views;
  const site = SITE_IDS.find((known) => known === value.site);
  if (site) account.site = site;
  const source = parseSource(value.source);
  if (source) account.source = source;
  const take = parseTake(value.take);
  if (take) account.take = take;
  const gap = parseGap(value.gap);
  if (gap) account.gap = gap;
  if (value.own === true) account.own = true;
  if (Array.isArray(value.favorites)) {
    for (const key of value.favorites) if (typeof key === "string") account.favorites.add(key);
  }
  if (isRecord(value.seenPosts)) {
    for (const [key, at] of Object.entries(value.seenPosts)) if (isTime(at) && at > (account.seenAt ?? 0)) account.seenPosts.set(key, at);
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
    raw = await readText(stateFile());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
    throw error;
  }
  const state = parseState(raw);
  return state ? { kind: "ok", state } : { kind: "corrupt" };
}

function parseState(raw: string): State | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(json) || !isTime(json.baseline) || !isRecord(json.accounts)) return null;
  const accounts = new Map<string, Account>();
  for (const [key, value] of Object.entries(json.accounts)) {
    if (isRecord(value)) accounts.set(key, parseAccount(value));
  }
  return { baseline: json.baseline, accounts, albums: parseAlbums(json.albums) };
}

function plain(state: State) {
  const accounts = Object.fromEntries(
    [...state.accounts].map(([key, { seenAt, seenPosts, openedAt, views, site, source, take, gap, own, favorites, resume }]) => [
      key,
      // JSON leaves out what is undefined.
      { seenAt, seenPosts: seenPosts.size > 0 ? Object.fromEntries(seenPosts) : undefined, openedAt, views, site, source, take, gap, own, favorites: [...favorites], resume: Object.fromEntries(resume) },
    ]),
  );
  return { baseline: state.baseline, accounts, albums: state.albums };
}

async function writeState(state: State): Promise<void> {
  const file = stateFile();
  const held = shared();
  held.cached = null;
  held.writes += 1;
  try {
    await writeJson(file, plain(state));
  } finally {
    held.writes += 1;
    held.reading = null;
  }
  const info = await statOf(file);
  held.cached = info && isSettled(info.mtimeMs, Date.now()) ? { stamp: fileStamp(file, info), state } : null;
}

async function readCached(): Promise<ReadResult> {
  const file = stateFile();
  const held = shared();
  const { writes } = held;
  const info = await statOf(file);
  const stamp = info ? fileStamp(file, info) : null;
  const { cached } = held;
  if (cached && cached.stamp === stamp) return { kind: "ok", state: cached.state };
  const readAt = Date.now();
  const read = await readState();
  if (read.kind === "ok" && info && stamp && isSettled(info.mtimeMs, readAt) && held.writes === writes) held.cached = { stamp, state: read.state };
  return read;
}

function readShared(): Promise<ReadResult> {
  const held = shared();
  if (held.reading) return held.reading;
  const reading: Promise<ReadResult> = readCached().finally(() => {
    // A write lets go of this read, and the one in its place may be a newer one.
    if (held.reading === reading) held.reading = null;
  });
  held.reading = reading;
  return reading;
}

/** Applies a change and saves it. `change` returns false when there is nothing new to write. */
function update(change: (state: State) => boolean, { notify = true } = {}): Promise<void> {
  return shared().chain(async () => {
    const read = await readState();
    // Kept aside rather than overwritten: it may hold favorites worth recovering by hand.
    if (read.kind === "corrupt") await rename(stateFile(), `${stateFile()}.corrupt-${Date.now()}`);
    // A damaged file goes on from the last daily copy, so at most a day's marks are lost.
    const state = read.kind === "ok" ? read.state : ((read.kind === "corrupt" ? await newestCopy(parseState) : null) ?? emptyState());
    const changed = change(state);
    if (!changed && read.kind === "ok") return;
    if (read.kind === "ok") await keepDailyCopy(stateFile());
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
    if (read.kind !== "ok" && save) {
      // The baseline has to be on disk at once, or it would move on every render and nothing would ever be new. A
      // damaged file is replaced by its last good copy.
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
    ...(entry?.seenPosts.size ? { seenPosts: Object.fromEntries(entry.seenPosts) } : {}),
    ...(entry?.openedAt === undefined ? {} : { openedAt: entry.openedAt }),
    ...(entry?.views === undefined ? {} : { views: entry.views }),
    ...(entry?.site === undefined ? {} : { site: entry.site }),
    ...(entry?.source === undefined ? {} : { source: entry.source }),
    ...(entry?.take === undefined ? {} : { take: entry.take }),
    ...(entry?.gap === undefined ? {} : { gap: entry.gap }),
    ...(entry?.own ? { own: true } : {}),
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
  const entry = (await load()).accounts.get(folderKey(account));
  // Settled once (`settleFolderSources`), a run of another site in the folder never changes it.
  if (entry?.source) return entry.source.site;
  const stored = entry?.site;
  if (!fromHistory || fromHistory === stored) return fromHistory ?? stored;
  await update((state) => {
    accountOf(state, account).site = fromHistory;
    return true;
  }).catch((error: unknown) => console.warn("grabberX: could not remember an account's site.", error));
  return fromHistory;
}

/** The folders, by `folderKey`, that are known to be this account's. */
export async function foldersOnRecord({ site, account }: { site: SiteId; account: string }): Promise<Set<string>> {
  const { accounts } = await load({ save: false });
  const wanted = account.toLowerCase();
  return new Set([...accounts].flatMap(([key, { source }]) => (source?.site === site && source.account?.toLowerCase() === wanted ? [key] : [])));
}

/** Keeps whose folder each one is. One write for all that changed. */
export async function rememberSources(sources: ReadonlyArray<{ folder: string; source: AccountSource }>): Promise<void> {
  const same = (a: AccountSource | undefined, b: AccountSource) => a?.site === b.site && a.account === b.account && a.id === b.id && a.at === b.at;
  const { accounts } = await load({ save: false });
  if (sources.every(({ folder, source }) => same(accounts.get(folderKey(folder))?.source, source))) return;
  await update((state) => {
    let changed = false;
    for (const { folder, source } of sources) {
      const entry = accountOf(state, folder);
      if (same(entry.source, source)) continue;
      entry.source = source;
      entry.site = source.site;
      changed = true;
    }
    return changed;
  }).catch((error: unknown) => console.warn("grabberX: could not remember which account a folder holds.", error));
}

/**
 * Whose folder it is, as the user said. `keys` are the names its posts get with the new site, by the ones they had, so
 * favorites and albums keep them. A `gap` makes the next update read the whole account.
 */
export function setAccountSource(folder: string, source: AccountSource, { keys, gap }: { keys: ReadonlyMap<string, ReadonlySet<string>>; gap?: HistoryGap }): Promise<void> {
  return update((state) => {
    const entry = accountOf(state, folder);
    entry.source = source;
    entry.site = source.site;
    if (gap) entry.gap = gap;
    if (keys.size === 0) return true;
    entry.favorites = new Set([...entry.favorites].flatMap((key) => [...(keys.get(key) ?? [key])]));
    for (const album of state.albums) {
      const seen = new Set<string>();
      album.posts = album.posts
        .flatMap((post) => (folderKey(post.account) === folderKey(folder) ? [...(keys.get(post.key) ?? [post.key])].map((key) => ({ ...post, key })) : [post]))
        .filter((post) => {
          const name = `${folderKey(post.account)}\0${post.key}`;
          return !seen.has(name) && seen.add(name);
        });
    }
    return true;
  });
}

/** Keeps what the updates of each folder take. One write for all that changed. */
export async function saveTakes(takes: ReadonlyArray<{ folder: string; take: SavedTake }>): Promise<void> {
  if (takes.length === 0) return;
  await update((state) => {
    let changed = false;
    for (const { folder, take } of takes) {
      const entry = accountOf(state, folder);
      if (entry.take && entry.take.at === take.at && isSameTake(entry.take, take)) continue;
      entry.take = take;
      changed = true;
    }
    return changed;
  });
}

/** Keeps what the runs that leave the history knew to be missing, or drops it where a later run got it. */
export async function rememberGaps(gaps: ReadonlyArray<{ folder: string; gap: HistoryGap | undefined }>): Promise<void> {
  const same = (a: HistoryGap | undefined, b: HistoryGap | undefined) => a?.at === b?.at && a?.since === b?.since;
  const { accounts } = await load({ save: false });
  if (gaps.every(({ folder, gap }) => same(accounts.get(folderKey(folder))?.gap, gap))) return;
  await update((state) => {
    for (const { folder, gap } of gaps) accountOf(state, folder).gap = gap;
    return true;
  });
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
    seeAll(accountOf(state, account), at);
    return true;
  });
}

function seeAll(entry: Account, at: number): void {
  entry.seenAt = at;
  // A post seen while this was on its way was seen later.
  for (const [key, seen] of entry.seenPosts) if (seen <= at) entry.seenPosts.delete(key);
}

export interface SeenPosts {
  account: string;
  keys: readonly string[];
  /** When they were seen; a phone away from the PC says it later. */
  at: number;
}

/**
 * Marks single posts as seen. An open page isn't told: it keeps what it shows, and need not read everything again for each
 * post that is looked at.
 */
export function markPostsSeen(seen: readonly SeenPosts[]): Promise<void> {
  return update(
    (state) => {
      let changed = false;
      for (const { account, keys, at } of seen) {
        const entry = accountOf(state, account);
        for (const key of keys) {
          if (at <= Math.max(entry.seenAt ?? state.baseline, entry.seenPosts.get(key) ?? 0)) continue;
          entry.seenPosts.set(key, at);
          changed = true;
        }
      }
      return changed;
    },
    { notify: false },
  );
}

/** What every account's seen marks were before the last "Mark all seen" of the whole library, for its Undo. */
const beforeAllSeen = () => globalSingleton("gallery-state.all-seen", () => ({ marks: null as { at: number; accounts: Map<string, Pick<Account, "seenAt" | "seenPosts">> } | null }));

/** Marks everything in these accounts as seen. `undoAllSeen` takes it back, given the same `at`. */
export function markAllSeen(accounts: readonly string[], at: number = Date.now()): Promise<void> {
  return update((state) => {
    const before = new Map<string, Pick<Account, "seenAt" | "seenPosts">>();
    for (const account of accounts) {
      const entry = accountOf(state, account);
      before.set(folderKey(account), { ...(entry.seenAt === undefined ? {} : { seenAt: entry.seenAt }), seenPosts: new Map(entry.seenPosts) });
      seeAll(entry, at);
    }
    beforeAllSeen().marks = { at, accounts: before };
    return before.size > 0;
  });
}

/** False when there is nothing to take back. What was seen since stays seen. */
export async function undoAllSeen(at: number): Promise<boolean> {
  const { marks } = beforeAllSeen();
  if (marks?.at !== at) return false;
  beforeAllSeen().marks = null;
  await update((state) => {
    for (const [key, before] of marks.accounts) {
      const entry = state.accounts.get(key);
      if (!entry || entry.seenAt !== at) continue;
      if (before.seenAt === undefined) delete entry.seenAt;
      else entry.seenAt = before.seenAt;
      entry.seenPosts = new Map([...before.seenPosts, ...entry.seenPosts]);
    }
    return true;
  });
  return true;
}

export function recordOpened(account: string, at: number = Date.now()): Promise<void> {
  return update(
    (state) => {
      const entry = accountOf(state, account);
      entry.openedAt = at;
      entry.views = viewed(entry.views, at);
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
  globalSingleton("gallery-state.forgotten", () => new Map<string, { at: number; favorite: boolean; albums: string[]; resume?: ResumePoint }>());
const forgottenKey = (account: string, path: string) => `${folderKey(account)}\0${path}`;

export function forgetFile(account: string, path: string): Promise<void> {
  return update((state) => {
    // A post-id key stays: the post's other files may still be there. A path key belongs to this file alone.
    const albums: string[] = [];
    for (const album of state.albums) if (removeAlbumPosts(album, [{ account, key: path }], folderKey) > 0) albums.push(album.id);
    const entry = state.accounts.get(folderKey(account));
    const resume = entry?.resume.get(path);
    const resumed = entry?.resume.delete(path) ?? false;
    const favorite = entry?.favorites.delete(path) ?? false;
    if (favorite || resumed || albums.length > 0) {
      const kept = forgotten();
      const now = Date.now();
      for (const [key, value] of kept) if (now - value.at > FORGOTTEN_KEEP_MS) kept.delete(key);
      kept.set(forgottenKey(account, path), { at: now, favorite, albums, ...(resume ? { resume } : {}) });
    }
    return favorite || resumed || albums.length > 0;
  });
}

/** Puts back what deleting a file took from its marks and albums, after the file came back from the Recycle Bin. */
export function rememberFile(account: string, path: string): Promise<void> {
  const key = forgottenKey(account, path);
  const kept = forgotten().get(key);
  forgotten().delete(key);
  if (!kept || Date.now() - kept.at > FORGOTTEN_KEEP_MS) return Promise.resolve();
  return update((state) => {
    const entry = accountOf(state, account);
    if (kept.favorite) entry.favorites.add(path);
    if (kept.resume) entry.resume.set(path, kept.resume);
    for (const album of state.albums) if (kept.albums.includes(album.id)) addAlbumPosts(album, [{ account, key: path }], folderKey);
    return true;
  });
}

/** What an account had here: its marks, and its posts in albums. */
export interface TakenAccount {
  entry?: Account;
  albums: { id: string; keys: string[] }[];
}

/** Takes an account's marks and album posts out, after its folder went to the Recycle Bin. */
export async function takeAccountState(account: string): Promise<TakenAccount> {
  const key = folderKey(account);
  const taken: TakenAccount = { albums: [] };
  await update((state) => {
    taken.albums = [];
    taken.entry = state.accounts.get(key);
    // Its archive went with the folder, so the runs before now say nothing about one downloaded under this name again.
    state.accounts.set(key, { ...emptyAccount(), gap: { at: new Date().toISOString() } });
    for (const album of state.albums) {
      const posts = album.posts.filter((post) => folderKey(post.account) === key);
      if (posts.length === 0) continue;
      taken.albums.push({ id: album.id, keys: posts.map((post) => post.key) });
      removeAlbumPosts(album, posts, folderKey);
    }
    return true;
  });
  return taken;
}

/** Puts back what `takeAccountState` took, after the folder came back. */
export function returnAccountState(account: string, { entry, albums }: TakenAccount): Promise<void> {
  return update((state) => {
    if (entry) state.accounts.set(folderKey(account), entry);
    else state.accounts.delete(folderKey(account));
    for (const album of state.albums) {
      const keys = albums.find((taken) => taken.id === album.id)?.keys ?? [];
      if (keys.length > 0) addAlbumPosts(album, keys.map((key) => ({ account, key })), folderKey);
    }
    return true;
  });
}

/** Starts the marks of a folder the user made. What was kept under its name belonged to a folder that is gone. */
export function startOwnAccount(account: string, source: AccountSource | undefined): Promise<void> {
  return update((state) => {
    const key = folderKey(account);
    state.accounts.set(key, {
      ...emptyAccount(),
      own: true,
      // Nothing is new in a folder that was just made. Its first update reads the whole account: no post of it is here.
      seenAt: Date.now(),
      ...(source ? { source, site: source.site, gap: { at: new Date().toISOString() } } : {}),
    });
    for (const album of state.albums) removeAlbumPosts(album, album.posts.filter((post) => folderKey(post.account) === key), folderKey);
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
    let moved = false;
    for (const album of state.albums) {
      // As with the account's marks, posts kept under the target name belonged to a folder that is gone.
      removeAlbumPosts(album, album.posts.filter((post) => folderKey(post.account) === toKey), folderKey);
      for (const post of album.posts) {
        if (folderKey(post.account) !== fromKey) continue;
        post.account = to;
        moved = true;
      }
    }
    if (!entry) return stale || moved;
    state.accounts.delete(fromKey);
    state.accounts.set(toKey, entry);
    return true;
  });
}

/**
 * Splits remembered site, favorites, video resume points and album membership after a mixed-site folder is separated.
 * `source` keeps `keepSite` and any marks not claimed by a split target.
 */
export function splitAccountState(
  source: string,
  keepSite: SiteId,
  keepSource: AccountSource | undefined,
  splits: ReadonlyArray<{
    folder: string;
    site: SiteId;
    source?: AccountSource;
    movedPaths: ReadonlySet<string>;
    movedFavoriteKeys: ReadonlySet<string>;
  }>,
): Promise<void> {
  return update((state) => {
    const sourceKey = folderKey(source);
    const from = accountOf(state, source);
    from.site = keepSite;
    from.source = keepSource ?? { site: keepSite };
    for (const split of splits) {
      const targetKey = folderKey(split.folder);
      if (targetKey === sourceKey) continue;
      const to = accountOf(state, split.folder);
      to.site = split.site;
      to.source = split.source ?? { site: split.site };
      // Whose posts it was about isn't known, and a point of one site means nothing on another.
      if (from.gap && !to.gap) to.gap = { at: from.gap.at };
      if (from.seenAt !== undefined && to.seenAt === undefined) to.seenAt = from.seenAt;
      for (const path of split.movedPaths) {
        const point = from.resume.get(path);
        if (!point) continue;
        to.resume.set(path, point);
        from.resume.delete(path);
      }
      for (const path of split.movedPaths) {
        const key = postKeyOf({ path, name: path.slice(path.lastIndexOf("/") + 1) }, split.site);
        // Under the other site's rules the file may have gone by its path.
        const seen = from.seenPosts.get(key) ?? from.seenPosts.get(path);
        if (seen === undefined) continue;
        to.seenPosts.set(key, seen);
      }
      for (const favKey of split.movedFavoriteKeys) {
        if (!from.favorites.has(favKey)) continue;
        to.favorites.add(favKey);
        from.favorites.delete(favKey);
      }
      for (const album of state.albums) {
        for (const post of album.posts) {
          if (folderKey(post.account) === sourceKey && split.movedFavoriteKeys.has(post.key)) {
            post.account = split.folder;
          }
        }
      }
    }
    return true;
  });
}

/** Moves the marks of one file to another account, where it is now at `path`. */
export function moveFileMarks(from: string, was: string, to: string, path: string): Promise<void> {
  return update((state) => {
    const source = state.accounts.get(folderKey(from));
    const target = accountOf(state, to);
    const keyOf = (key: string) => (key === was ? path : key);
    for (const key of source?.favorites ?? []) target.favorites.add(keyOf(key));
    const point = source?.resume.get(was);
    if (point) target.resume.set(path, point);
    for (const album of state.albums) {
      for (const post of album.posts) if (folderKey(post.account) === folderKey(from)) Object.assign(post, { account: to, key: keyOf(post.key) });
    }
    for (const [key, at] of source?.seenPosts ?? []) target.seenPosts.set(keyOf(key), at);
    source?.seenPosts.clear();
    source?.favorites.clear();
    source?.resume.clear();
    return true;
  });
}

/** Everything here as one file, for `importMarks` on this PC or another. */
export async function exportMarks(): Promise<string> {
  return JSON.stringify({ app: "grabberX", kind: "marks", ...plain(await load()) }, null, 2);
}

/**
 * Adds the favorites, albums and resume points of an export or a daily copy. What is here wins where both have
 * something, and an album of the same name gets the posts it lacks. Null when the text is not such a file.
 */
export async function importMarks(text: string): Promise<ImportedMarks | null> {
  const from = parseState(text);
  if (!from) return null;
  const added: ImportedMarks = { favorites: 0, albums: 0, posts: 0 };
  await update((state) => {
    let changed = false;
    for (const [key, theirs] of from.accounts) {
      const ours = accountOf(state, key);
      for (const favorite of theirs.favorites) {
        if (ours.favorites.has(favorite)) continue;
        ours.favorites.add(favorite);
        added.favorites += 1;
      }
      for (const [path, point] of theirs.resume) {
        if (ours.resume.has(path)) continue;
        ours.resume.set(path, point);
        changed = true;
      }
      // Before its site and source, which would say that the folder is known here already.
      if (theirs.own && !ours.own && !ours.site && !ours.source) {
        ours.own = true;
        changed = true;
      }
      if (!ours.site && theirs.site) {
        ours.site = theirs.site;
        changed = true;
      }
      if (!ours.take && theirs.take) {
        ours.take = theirs.take;
        changed = true;
      }
      if (!ours.source && theirs.source) {
        ours.source = theirs.source;
        changed = true;
      }
    }
    for (const theirs of from.albums) {
      let ours = state.albums.find((album) => album.id === theirs.id) ?? state.albums.find((album) => sameAlbumName(album.name, theirs.name));
      if (!ours) {
        if (state.albums.length >= ALBUMS_MAX) continue;
        state.albums.push((ours = { ...theirs, posts: [] }));
        added.albums += 1;
      }
      added.posts += addAlbumPosts(ours, theirs.posts, folderKey);
    }
    return changed || added.favorites + added.albums + added.posts > 0;
  });
  return added;
}

// ---- Albums ---------------------------------------------------------------------------------------------

export class AlbumError extends Error {}

function albumOf(state: State, id: string): Album {
  const album = state.albums.find((candidate) => candidate.id === id);
  if (!album) throw new AlbumError("That album doesn't exist anymore.");
  return album;
}

function uniqueName(state: State, name: string, except?: string): void {
  if (state.albums.some((album) => album.id !== except && sameAlbumName(album.name, name))) {
    throw new AlbumError(`There is already an album called "${name}".`);
  }
}

export async function listAlbums({ save = true } = {}): Promise<Album[]> {
  return (await load({ save })).albums;
}

export async function albumSummaries({ save = true } = {}): Promise<AlbumSummary[]> {
  return (await listAlbums({ save })).map(({ id, name, posts }) => ({ id, name, posts: posts.length }));
}

export async function getAlbum(id: string, { save = true } = {}): Promise<Album | null> {
  return (await listAlbums({ save })).find((album) => album.id === id) ?? null;
}

/** Makes an album, with posts in it already when given. Throws AlbumError with words for the user. */
export async function createAlbum(rawName: string, posts: readonly AlbumPost[] = []): Promise<Album> {
  const name = albumName(rawName);
  if (!name.ok) throw new AlbumError(name.error);
  let made: Album | null = null;
  await update((state) => {
    if (state.albums.length >= ALBUMS_MAX) throw new AlbumError(`You can keep up to ${ALBUMS_MAX} albums.`);
    uniqueName(state, name.name);
    const album: Album = { id: randomBytes(6).toString("hex"), name: name.name, createdAt: Date.now(), posts: [] };
    addAlbumPosts(album, posts, folderKey);
    state.albums.push(album);
    made = album;
    return true;
  });
  return made!;
}

export async function renameAlbum(id: string, rawName: string): Promise<void> {
  const name = albumName(rawName);
  if (!name.ok) throw new AlbumError(name.error);
  await update((state) => {
    const album = albumOf(state, id);
    if (album.name === name.name) return false;
    uniqueName(state, name.name, id);
    album.name = name.name;
    return true;
  });
}

/** Deletes the album only; its posts stay where they are. */
export async function deleteAlbum(id: string): Promise<void> {
  await update((state) => {
    const before = state.albums.length;
    state.albums = state.albums.filter((album) => album.id !== id);
    return state.albums.length !== before;
  });
}

/** Adds or takes out posts. Returns how many changed. */
export async function changeAlbumPosts(id: string, posts: readonly AlbumPost[], on: boolean): Promise<number> {
  let changed = 0;
  await update((state) => {
    const album = albumOf(state, id);
    if (on && posts.length > 0 && album.posts.length >= ALBUM_POSTS_MAX) {
      throw new AlbumError("That album is full.");
    }
    changed = on ? addAlbumPosts(album, posts, folderKey) : removeAlbumPosts(album, posts, folderKey);
    return changed > 0;
  });
  return changed;
}

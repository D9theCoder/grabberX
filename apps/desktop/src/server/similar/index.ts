import "server-only";
import { createHash } from "node:crypto";
import type { Hash } from "node:crypto";
import { access, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { postKeyOf } from "@grabberx/shared/lib/gallery";
import type { FavoriteGroup, GalleryItem } from "@grabberx/shared/lib/gallery";
import { fileIdOf } from "@grabberx/shared/gallery/sections";
import { packLooks } from "@grabberx/shared/lib/looks-file";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import { mostAlike } from "@grabberx/shared/lib/similar";
import type { SimilarAnswer, SimilarProgress } from "@grabberx/shared/lib/similar";
import { folderKey } from "@/lib/update-spec";
import { listAccountMedia, listPostGroups } from "@/server/gallery-media";
import { listAccounts } from "@/server/library";
import { parseRelativePath, resolveMediaPath, statMediaFile } from "@/server/media";
import { mapLimit } from "@/server/pool";
import { LOOK_SIDE, LOOK_SIZE, lookOf, similarFolder, stopModel } from "@/server/similar/model";
import { globalSingleton } from "@/server/singleton";
import { inTransaction } from "@/server/sqlite";
import { gatherHome, getSettings } from "@/server/store";
import { cachedThumbnail, getThumbnail, loadSharp, thumbnailsBusy } from "@/server/thumbs";
import { captureVideoPoster, findFfmpeg } from "@/server/video-poster";

/**
 * **More like this** (ADR-54): what every photo looks like, and every video by its poster, as 384 small numbers in
 * `similar.sqlite3`. A small model on this PC works them out; no picture leaves it. Nothing is read before the first time
 * someone asks, and each time after that only what is new. Deleting the file costs only that work again.
 */

const MOST = 120;
/** Under this, two pictures have no more in common than any two. */
const LEAST = 0.4;
/** Pictures got ready beside the one the model looks at. */
const READY = 3;
const SAVE_EVERY = 50;
const BUSY_WAIT_MS = 300;
/** How long an answer waits to know whether there is anything new to look at. */
const LIST_WAIT_MS = 2000;

interface Row {
  account: string;
  path: string;
}
interface State {
  db: DatabaseSync | null;
  file: string;
  job: Promise<void> | null;
  /** Done once the pass knows what is new. */
  listed: Promise<void>;
  stop: boolean;
  progress: SimilarProgress;
  /** Every look in memory while it is being asked for. Null after a change. */
  held: { rows: Row[]; looks: Int8Array } | null;
  /** While the file is deleted, nothing may open it again. */
  clearing: Promise<void> | null;
  /** Goes up when the file is let go or an account gets another name: a look asked for before then isn't kept. */
  epoch: number;
}

const indexFile = () => join(gatherHome(), "similar.sqlite3");
const state = () => globalSingleton("similar", (): State => ({ db: null, file: "", job: null, listed: Promise.resolve(), stop: false, progress: { running: false, done: 0, total: 0 }, held: null, clearing: null, epoch: 0 }));
const exists = () => access(indexFile()).then(() => true, () => false);
const versionOf = ({ size, mtimeMs }: { size: number; mtimeMs: number }) => `${size.toString(16)}-${Math.floor(mtimeMs).toString(16)}`;

async function open(): Promise<DatabaseSync> {
  const held = state();
  const file = indexFile();
  if (held.db && held.file === file) return held.db;
  await mkdir(dirname(file), { recursive: true });
  while (held.clearing) await held.clearing;
  if (held.db && held.file === file) return held.db;
  held.db?.close();
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");
  // An empty look is a picture that couldn't be read. It isn't tried again until the file changes.
  db.exec("CREATE TABLE IF NOT EXISTS looks (account TEXT, path TEXT, v TEXT, look BLOB, PRIMARY KEY (account, path)) WITHOUT ROWID");
  Object.assign(held, { db, file, held: null });
  return db;
}

/** The index, for work without a wait in it: after one, it may have been closed. */
async function withIndex<T>(work: (db: DatabaseSync) => T): Promise<T> {
  let db = await open();
  while (state().db !== db) db = await open();
  return work(db);
}

type Picture = Pick<GalleryItem, "path" | "kind" | "size" | "mtimeMs"> & { account: string };

/** The picture as the model takes it, or null when nothing can be drawn of it. From the grid's own thumbnail where there is one. */
async function pixelsOf(mediaRoot: string, picture: Picture): Promise<Uint8Array | null> {
  const { full } = await resolveMediaPath(mediaRoot, picture.account, picture.path);
  let thumb = await (picture.kind === "video" ? cachedThumbnail(full, 480, picture) : getThumbnail(full, 480, picture, "idle"));
  if (!thumb && picture.kind === "video") {
    const ffmpeg = await findFfmpeg();
    if (ffmpeg && (await captureVideoPoster(ffmpeg, full, picture))) thumb = await cachedThumbnail(full, 480, picture);
  }
  const sharp = await loadSharp();
  if (!thumb || !sharp) return null;
  return new Uint8Array(await sharp(thumb).resize(LOOK_SIDE, LOOK_SIDE, { fit: "cover" }).flatten({ background: "#fff" }).toColourspace("srgb").removeAlpha().raw().toBuffer());
}

async function read(folder: string, mediaRoot: string, picture: Picture): Promise<Int8Array | null> {
  const pixels = await pixelsOf(mediaRoot, picture).catch(() => null);
  return pixels?.length === LOOK_SIDE * LOOK_SIDE * 3 ? lookOf(folder, pixels) : null;
}

/** A look to keep: what it found, or nothing for a picture that can't be read. One that is gone meanwhile may be back under another name. */
const isSettledLook = async (picture: Picture, look: Int8Array | null) => look !== null || (await statMediaFile(picture.account, picture.path).then(() => true, () => false));

const put = (db: DatabaseSync, { account, path, ...file }: Picture, look: Int8Array | null) =>
  db.prepare("INSERT OR REPLACE INTO looks VALUES (?, ?, ?, ?)").run(folderKey(account), path, versionOf(file), look ? new Uint8Array(look.buffer, look.byteOffset, look.length) : new Uint8Array(0));

/** Looks at the pictures that are new or changed, and forgets the ones that are gone. Calls that overlap share one pass. */
export function readLooks(): Promise<void> {
  const held = state();
  if (held.job) return held.job;
  held.stop = false;
  held.progress = { running: true, done: 0, total: 0 };
  const { promise, resolve } = Promise.withResolvers<void>();
  held.listed = promise;
  held.job = readAll(resolve)
    .catch((error: unknown) => console.error("grabberX: looking at the pictures stopped.", error))
    .finally(() => {
      held.job = null;
      held.progress = { ...held.progress, running: false };
      resolve();
    });
  return held.job;
}

async function readAll(listed: () => void): Promise<void> {
  const held = state();
  const folder = similarFolder();
  if (!folder) return;
  const [db, { mediaRoot }, accounts] = [await open(), await getSettings(), await listAccounts()];
  const work: Picture[] = [];
  for (const account of accounts) {
    if (held.stop) return;
    if (account.remote) continue;
    const items = await listAccountMedia(account.folder).catch(() => null);
    // A folder renamed a moment ago lists nothing, and its looks are about to follow it.
    const isHere = await resolveMediaPath(mediaRoot, account.folder, "").then(() => true, () => false);
    if (held.stop || held.db !== db) return;
    if (!items || !isHere) continue;
    const known = new Map((db.prepare("SELECT path, v FROM looks WHERE account = ?").all(folderKey(account.folder)) as { path: string; v: string }[]).map(({ path, v }) => [path, v]));
    for (const item of items) {
      if (item.remote) continue;
      if (known.get(item.path) !== versionOf(item)) work.push({ account: account.folder, path: item.path, kind: item.kind, size: item.size, mtimeMs: item.mtimeMs });
      known.delete(item.path);
    }
    if (known.size > 0) {
      inTransaction(db, () => {
        for (const path of known.keys()) db.prepare("DELETE FROM looks WHERE account = ? AND path = ?").run(folderKey(account.folder), path);
      });
      held.held = null;
    }
  }
  // A disk that is away for a moment lists no account, and all of this work would be gone.
  if (accounts.length > 0) {
    const here = new Set(accounts.map(({ folder: name }) => folderKey(name)));
    const gone = (db.prepare("SELECT DISTINCT account FROM looks").all() as { account: string }[]).filter(({ account }) => !here.has(account));
    if (gone.length > 0) inTransaction(db, () => gone.forEach(({ account }) => db.prepare("DELETE FROM looks WHERE account = ?").run(account)));
  }
  held.progress = { running: work.length > 0, done: 0, total: work.length };
  listed();
  let done = 0;
  await mapLimit(work, READY, async (picture) => {
    if (held.stop) return;
    while (thumbnailsBusy() && !held.stop) await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT_MS));
    const look = await read(folder, mediaRoot, picture);
    const keeps = await isSettledLook(picture, look);
    // Cleared or closed while the model looked.
    if (held.stop || held.db !== db) return;
    if (keeps) put(db, picture, look);
    done += 1;
    held.progress = { running: true, done, total: work.length };
    if (done % SAVE_EVERY === 0) held.held = null;
  });
  held.held = null;
}

export const similarProgress = (): SimilarProgress => state().progress;

function looks(db: DatabaseSync): { rows: Row[]; looks: Int8Array } {
  const held = state();
  if (held.held) return held.held;
  const found = (db.prepare("SELECT account, path, look FROM looks").all() as unknown as (Row & { look: Uint8Array })[]).filter(({ look }) => look.length === LOOK_SIZE);
  const all = new Int8Array(found.length * LOOK_SIZE);
  found.forEach(({ look }, index) => all.set(new Int8Array(look.buffer, look.byteOffset, look.length), index * LOOK_SIZE));
  held.held = { rows: found.map(({ account, path }) => ({ account, path })), looks: all };
  return held.held;
}

/**
 * The files that look most like this one, from every account, and starts looking at what is new. The other files of its own
 * post are left out: they are beside it already.
 */
export async function similarTo(account: string, path: string): Promise<SimilarAnswer> {
  const folder = similarFolder();
  if (!folder) return { files: [], progress: similarProgress(), problem: "missing" };
  const { name, info } = await statMediaFile(account, path);
  const { mediaRoot } = await getSettings();
  const file: Picture = { account, path: parseRelativePath(path).join("/"), kind: mediaKindOf(name) ?? "image", size: info.size, mtimeMs: info.mtimeMs };
  const saved = await withIndex((db) => db.prepare("SELECT v, look FROM looks WHERE account = ? AND path = ?").get(folderKey(account), file.path) as { v: string; look: Uint8Array } | undefined);
  let look = saved?.v === versionOf(file) && saved.look.length === LOOK_SIZE ? new Int8Array(saved.look.buffer, saved.look.byteOffset, saved.look.length) : null;
  if (!look) {
    const { epoch } = state();
    look = await read(folder, mediaRoot, file);
    const fresh = look;
    if (await isSettledLook(file, fresh)) await withIndex((db) => state().epoch === epoch && put(db, file, fresh));
  }
  void readLooks();
  await Promise.race([state().listed, new Promise((resolve) => setTimeout(resolve, LIST_WAIT_MS))]);
  if (!look) return { files: [], progress: similarProgress(), problem: "unreadable" };
  const { rows, looks: all } = await withIndex(looks);
  const own = folderKey(account);
  const post = postKeyOf({ path: file.path, name: file.path.slice(file.path.lastIndexOf("/") + 1) });
  const names = new Map((await listAccounts()).map((entry) => [folderKey(entry.folder), entry.folder]));
  const found = mostAlike(look, all, {
    most: MOST,
    least: LEAST,
    skip: (index) => {
      const row = rows[index]!;
      return !names.has(row.account) || (row.account === own && (row.path === file.path || postKeyOf({ path: row.path, name: row.path.slice(row.path.lastIndexOf("/") + 1) }) === post));
    },
  });
  return { files: found.map(({ index }) => ({ account: names.get(rows[index]!.account)!, path: rows[index]!.path })), progress: similarProgress() };
}

/**
 * For a phone that keeps a copy (ADR-63): each account with looks, and a mark that changes when they do. Empty until someone
 * asked for More like this once. After that it also starts looking at what is new, so the copy keeps up.
 */
export async function lookStamps(): Promise<Map<string, string>> {
  const stamps = new Map<string, string>();
  if (!similarFolder() || !(await exists())) return stamps;
  const names = new Map((await listAccounts()).map((entry) => [folderKey(entry.folder), entry.folder]));
  const marks = new Map<string, Hash>();
  await withIndex((db) => {
    for (const { account, path, v } of db.prepare("SELECT account, path, v FROM looks WHERE length(look) = ? ORDER BY account, path").iterate(LOOK_SIZE) as Iterable<{ account: string; path: string; v: string }>) {
      const name = names.get(account);
      if (name === undefined) continue;
      const mark = marks.get(name) ?? createHash("sha1");
      marks.set(name, mark.update(`${path}\0${v}\n`));
    }
  });
  for (const [name, mark] of marks) stamps.set(name, mark.digest("base64url"));
  void readLooks();
  return stamps;
}

/** What is known of one account's pictures, as `unpackLooks` reads it. */
export async function packedLooks(account: string): Promise<Uint8Array> {
  if (!(await exists())) return packLooks({ paths: [], looks: new Int8Array(0) });
  const rows = await withIndex((db) => db.prepare("SELECT path, look FROM looks WHERE account = ? AND length(look) = ? ORDER BY path").all(folderKey(account), LOOK_SIZE) as { path: string; look: Uint8Array }[]);
  const looks = new Int8Array(rows.length * LOOK_SIZE);
  rows.forEach(({ look }, index) => looks.set(new Int8Array(look.buffer, look.byteOffset, look.length), index * LOOK_SIZE));
  return packLooks({ paths: rows.map(({ path }) => path), looks });
}

/** The same with what the grid needs to show them. */
export async function similarGroups(account: string, path: string): Promise<SimilarAnswer & { groups: FavoriteGroup[]; favorites: string[] }> {
  const answer = await similarTo(account, path);
  const wanted = new Map<string, Set<string>>();
  for (const file of answer.files) wanted.set(file.account, (wanted.get(file.account) ?? new Set()).add(file.path));
  const favorites: string[] = [];
  const groups = await listPostGroups(
    (posts, marks, name) => {
      const starred = new Set(marks.favorites);
      return posts.flatMap((post) => {
        const items = post.items.filter((item) => wanted.get(name)?.has(item.path));
        if (items.length > 0 && starred.has(post.key)) favorites.push(fileIdOf(name, post.key));
        return items.length > 0 ? [{ ...post, items }] : [];
      });
    },
    { skip: (name) => !wanted.has(name) },
  );
  return { ...answer, groups, favorites };
}

/** Ends the pass under way, if there is one, and says whether there was. */
async function stopReading(): Promise<boolean> {
  const held = state();
  const was = held.job !== null;
  while (held.job) {
    held.stop = true;
    await held.job;
  }
  return was;
}

/**
 * A renamed account keeps its looks. Nothing is made while there are none. A pass under way knows only the old name: it
 * would write under that one and take the new one for an account that is gone, so it ends first and begins again after.
 */
export async function renameLooks(from: string, to: string): Promise<void> {
  if (folderKey(from) === folderKey(to) || !(await exists())) return;
  const held = state();
  let interrupted = false;
  for (let renamed = false; !renamed; ) {
    if (await stopReading()) interrupted = true;
    renamed = await withIndex((db) => {
      if (held.job) return false;
      inTransaction(db, () => {
        db.prepare("DELETE FROM looks WHERE account = ?").run(folderKey(to));
        db.prepare("UPDATE looks SET account = ? WHERE account = ?").run(folderKey(to), folderKey(from));
      });
      held.held = null;
      held.epoch += 1;
      return true;
    });
  }
  if (interrupted) void readLooks();
}

/** Stops the work and lets go of the file, which Windows can't delete while it is open. */
export async function closeLooks(): Promise<void> {
  await letGo();
}

/** `after` is for what may only happen while nothing can open the file again. */
async function letGo(after?: () => Promise<void>): Promise<void> {
  const held = state();
  held.stop = true;
  held.epoch += 1;
  await stopModel();
  await stopReading();
  held.db?.close();
  Object.assign(held, { db: null, held: null });
  if (!after) return;
  const clearing: Promise<void> = after().finally(() => {
    if (held.clearing === clearing) held.clearing = null;
  });
  held.clearing = clearing;
  await clearing;
}

export async function clearLooks(): Promise<void> {
  await letGo(async () => {
    for (const end of ["", "-wal", "-shm"]) await rm(`${indexFile()}${end}`, { force: true });
  });
  state().progress = { running: false, done: 0, total: 0 };
}

/** The files the looks are kept in, for Storage. */
export const lookFiles = () => ["", "-wal", "-shm"].map((end) => `${indexFile()}${end}`);

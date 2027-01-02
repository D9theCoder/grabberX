import "server-only";
import { createReadStream } from "node:fs";
import { access, lstat, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { CAPTION_NOTES, readCaptionNote } from "@grabberx/shared/lib/caption-step";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import type { CaptionRow } from "@grabberx/shared/lib/phone-captions";
import { postInfoOf, postStampOf } from "@grabberx/shared/lib/post-info";
import { METADATA_MAX_BYTES, metadataPathOf, postMetadataFromJson } from "@grabberx/shared/lib/post-metadata";
import type { PostMetadata } from "@grabberx/shared/lib/post-metadata";
import { SITE_IDS } from "@grabberx/shared/lib/spec";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { folderKey } from "@/lib/update-spec";
import { readTree } from "@/server/media-tree";
import { mapLimit } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { inTransaction as write } from "@/server/sqlite";
import { gatherHome } from "@/server/store";

/**
 * The text of every saved post, in `captions.sqlite3`. It comes from two places: what each download notes down about its
 * posts (`told`, ADR-53), which is kept only here, and the metadata files gallery-dl writes beside the media (**Save
 * metadata**, `seen`), which can be read again. `captions` holds one row for a post whose text either of them knows.
 */

const READERS = 8;
/** Posts are saved to the index this many at a time, so a first read of a big library can be closed and goes on later. */
const BATCH = 500;

const indexFile = () => join(gatherHome(), "captions.sqlite3");
const state = () => globalSingleton("caption-index", () => ({ db: null as DatabaseSync | null, file: "", reading: null as Promise<void> | null }));

async function open(): Promise<DatabaseSync> {
  const file = indexFile();
  const held = state();
  if (held.db && held.file === file) return held.db;
  held.db?.close();
  await mkdir(dirname(file), { recursive: true });
  // Another call may have opened it meanwhile.
  if (held.db && held.file === file) return held.db;
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");
  db.exec("CREATE TABLE IF NOT EXISTS seen (account TEXT, post TEXT, PRIMARY KEY (account, post)) WITHOUT ROWID");
  db.exec("CREATE TABLE IF NOT EXISTS told (account TEXT, post TEXT, text TEXT, url TEXT, posted_at INTEGER, PRIMARY KEY (account, post)) WITHOUT ROWID");
  // Accounts whose every post was asked for its caption.
  db.exec("CREATE TABLE IF NOT EXISTS whole (account TEXT PRIMARY KEY, at INTEGER) WITHOUT ROWID");
  // Trigrams find any part of a word and work in languages without spaces. A build of SQLite without them gets a
  // plain table, which the same queries read in full.
  try {
    db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS captions USING fts5 (text, account UNINDEXED, post UNINDEXED, tokenize = 'trigram')");
  } catch {
    db.exec("CREATE TABLE IF NOT EXISTS captions (text TEXT, account TEXT, post TEXT)");
  }
  Object.assign(held, { db, file });
  return db;
}

export interface CaptionSource {
  folder: string;
  dir: string;
  site?: SiteId;
}

/** Reads the metadata of posts not read before, and forgets the posts that are gone. Calls that overlap share one read. */
export function refreshCaptions(sources: readonly CaptionSource[]): Promise<void> {
  const held = state();
  held.reading ??= read(sources).finally(() => {
    held.reading = null;
  });
  return held.reading;
}

async function read(sources: readonly CaptionSource[]): Promise<void> {
  const db = await open();
  const accounts = new Set(sources.map(({ folder }) => folderKey(folder)));
  for (const { account } of db.prepare("SELECT DISTINCT account FROM seen").all() as { account: string }[]) {
    if (!accounts.has(account)) forgetSidecars(db, account);
  }
  for (const { folder, dir, site } of sources) {
    const account = folderKey(folder);
    // One file per post: gallery-dl repeats the post's text beside each of them.
    const posts = new Map<string, string>();
    for (const place of (await readTree(dir)).folders) {
      for (const name of place.described) {
        const post = postInfoOf(name, site)?.id ?? `${place.prefix}${name}`;
        if (!posts.has(post)) posts.set(post, join(place.dir, name));
      }
    }
    const seen = new Set((db.prepare("SELECT post FROM seen WHERE account = ?").all(account) as { post: string }[]).map(({ post }) => post));
    const gone = [...seen].filter((post) => !posts.has(post));
    if (gone.length > 0) write(db, () => gone.forEach((post) => forgetSidecars(db, account, post)));
    const fresh = [...posts].filter(([post]) => !seen.has(post));
    for (let start = 0; start < fresh.length; start += BATCH) {
      const texts = await mapLimit(fresh.slice(start, start + BATCH), READERS, async ([post, file]) => [post, await captionOf(file)] as const);
      write(db, () => {
        for (const [post, text] of texts) {
          if (text === undefined) continue;
          db.prepare("INSERT OR IGNORE INTO seen VALUES (?, ?)").run(account, post);
          if (text !== null && !toldText(db, account, post)) addText(db, account, post, text);
        }
      });
    }
  }
}

const TABLES = ["seen", "captions", "told", "whole"] as const;

const toldText = (db: DatabaseSync, account: string, post: string) =>
  (db.prepare("SELECT text FROM told WHERE account = ? AND post = ?").get(account, post) as { text: string | null } | undefined)?.text;

const addText = (db: DatabaseSync, account: string, post: string, text: string) =>
  db.prepare("INSERT INTO captions (text, account, post) VALUES (?, ?, ?)").run(text, account, post);

/** What the metadata files said, once they are gone. What a download noted down stays. */
function forgetSidecars(db: DatabaseSync, account: string, post?: string): void {
  if (post === undefined) {
    db.prepare("DELETE FROM captions WHERE account = ? AND post NOT IN (SELECT post FROM told WHERE account = ? AND text IS NOT NULL)").run(account, account);
    db.prepare("DELETE FROM seen WHERE account = ?").run(account);
    return;
  }
  if (!toldText(db, account, post)) db.prepare("DELETE FROM captions WHERE account = ? AND post = ?").run(account, post);
  db.prepare("DELETE FROM seen WHERE account = ? AND post = ?").run(account, post);
}

/** What a download said of one post. The newest word counts, but one that knows nothing takes nothing away. */
function tell(db: DatabaseSync, account: string, post: string, { caption, url, postedAt }: PostMetadata): void {
  const before = db.prepare("SELECT text, url, posted_at AS postedAt FROM told WHERE account = ? AND post = ?").get(account, post) as { text: string | null; url: string | null; postedAt: number | null } | undefined;
  const text = caption ?? before?.text ?? null;
  const next = [text, url ?? before?.url ?? null, postedAt ?? before?.postedAt ?? null] as const;
  if (before && before.text === next[0] && before.url === next[1] && before.postedAt === next[2]) return;
  db.prepare("INSERT OR REPLACE INTO told VALUES (?, ?, ?, ?, ?)").run(account, post, ...next);
  if (text === null || text === before?.text) return;
  const known = before?.text || db.prepare("SELECT 1 FROM seen WHERE account = ? AND post = ?").get(account, post);
  if (known) db.prepare("DELETE FROM captions WHERE account = ? AND post = ?").run(account, post);
  addText(db, account, post, text);
}

/** Where downloads put what they note down, until it is taken in here. */
export const captionNotesDir = () => join(gatherHome(), "captions");

/**
 * Takes in what downloads noted down: of the one called `name`, or everything left from before `before`, when the app was
 * closed in the middle of one. A file that can't be read stays for the next start.
 */
export async function takeCaptionNotes(mediaRoot: string, which: { name: string } | { before: number }): Promise<void> {
  const dir = captionNotesDir();
  for (const entry of await readdir(dir).catch(() => [])) {
    if (!entry.endsWith(CAPTION_NOTES) || ("name" in which && !entry.startsWith(`${which.name}.`))) continue;
    const file = join(dir, entry);
    try {
      if ("before" in which && (await stat(file)).mtimeMs >= which.before) continue;
      await takeNotes(file, mediaRoot);
      await rm(file, { force: true });
    } catch (error) {
      console.warn("grabberX: could not take in the captions of a download.", error);
    }
  }
}

/**
 * The file's name on the disk. gallery-dl corrects an ending that doesn't fit what it downloaded, after it noted the file
 * down, and a post without a number of its own goes by its file's name.
 */
function nameFinder(): (file: string) => Promise<string> {
  const folders = new Map<string, Promise<Map<string, string>>>();
  const stemOf = (name: string) => name.slice(0, name.length - extname(name).length).toLowerCase();
  return async (file) => {
    const [dir, name] = [dirname(file), basename(file)];
    let names = folders.get(dir);
    if (!names) {
      names = readdir(dir).then((all) => new Map(all.filter((each) => mediaKindOf(each) !== null).flatMap((each) => [[each, each], [stemOf(each), each]])), () => new Map());
      folders.set(dir, names);
    }
    const found = await names;
    return found.get(name) ?? found.get(stemOf(name)) ?? name;
  };
}

async function takeNotes(file: string, mediaRoot: string): Promise<void> {
  const db = await open();
  const nameOnDisk = nameFinder();
  let batch: [account: string, post: string, said: PostMetadata][] = [];
  const save = () => {
    write(db, () => batch.forEach((one) => tell(db, ...one)));
    batch = [];
  };
  for await (const line of createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity })) {
    const note = readCaptionNote(line);
    const said = note && postMetadataFromJson(line);
    if (!said) continue;
    const path = relative(mediaRoot, note.file).replaceAll("\\", "/");
    const slash = path.indexOf("/");
    if (slash < 1 || path.startsWith("../") || isAbsolute(path)) continue;
    const inside = path.slice(slash + 1);
    batch.push([folderKey(path.slice(0, slash)), postStampOf(basename(inside), note.site)?.id ?? inside.slice(0, inside.length - basename(inside).length) + (await nameOnDisk(note.file)), said]);
    if (batch.length >= BATCH) save();
  }
  save();
}

/** What a download noted down about a file's post. The file's name may be read by the rules of any site: only one names a post that is here. */
export async function toldOf(folder: string, path: string): Promise<PostMetadata | null> {
  if (!(await indexExists())) return null;
  const find = (await open()).prepare("SELECT text AS caption, url, posted_at AS postedAt FROM told WHERE account = ? AND post = ?");
  const name = basename(path);
  const keys = new Set([path, ...[undefined, ...SITE_IDS].flatMap((site) => postStampOf(name, site)?.id ?? [])]);
  for (const key of keys) {
    const found = find.get(folderKey(folder), key) as PostMetadata | undefined;
    if (found) return { caption: found.caption, postedAt: found.postedAt, url: found.url };
  }
  return null;
}

/** The accounts whose every post was asked for its caption, by `folderKey`. */
export async function wholeAccounts(): Promise<Set<string>> {
  if (!(await indexExists())) return new Set();
  return new Set(((await open()).prepare("SELECT account FROM whole").all() as { account: string }[]).map(({ account }) => account));
}

/** Files that came without their captions make an account one to ask again. */
export async function markWhole(folder: string, isWhole: boolean): Promise<void> {
  if (!isWhole && !(await indexExists())) return;
  const db = await open();
  if (isWhole) db.prepare("INSERT OR REPLACE INTO whole VALUES (?, ?)").run(folderKey(folder), Date.now());
  else db.prepare("DELETE FROM whole WHERE account = ?").run(folderKey(folder));
}

/** Files went to another account: what was noted down about them goes along. `keyOf` is a post's key there, or null for one that stays. */
export async function moveCaptions(from: string, to: string, keyOf: (post: string) => string | null): Promise<void> {
  const [source, target] = [folderKey(from), folderKey(to)];
  if (source === target || !(await indexExists())) return;
  const db = await open();
  const told = (account: string) => new Map((db.prepare("SELECT post, text FROM told WHERE account = ?").all(account) as { post: string; text: string | null }[]).map(({ post, text }) => [post, text]));
  const rows = (account: string) => new Map((db.prepare("SELECT rowid AS id, post FROM captions WHERE account = ?").all(account) as { id: number; post: string }[]).map(({ id, post }) => [post, id]));
  const [mine, theirs] = [told(source), told(target)];
  const moving = [...mine].flatMap(([post, text]) => {
    const key = keyOf(post);
    return key === null ? [] : [{ post, key, text }];
  });
  if (moving.length === 0) return;
  write(db, () => {
    const [from, there] = [rows(source), rows(target)];
    for (const { post, key, text } of moving) {
      if (text === null && theirs.get(key)) {
        db.prepare("DELETE FROM told WHERE account = ? AND post = ?").run(source, post);
        continue;
      }
      db.prepare("UPDATE OR REPLACE told SET account = ?, post = ? WHERE account = ? AND post = ?").run(target, key, source, post);
      // Without a text here, the row is a metadata file's. That file is read again where it is now.
      if (text === null) continue;
      if (there.has(key)) db.prepare("DELETE FROM captions WHERE rowid = ?").run(there.get(key)!);
      if (from.has(post)) db.prepare("UPDATE captions SET account = ?, post = ? WHERE rowid = ?").run(target, key, from.get(post)!);
      db.prepare("DELETE FROM seen WHERE account = ? AND post = ?").run(source, post);
    }
  });
}

/** The post's text, null when it has none, undefined when the file can't be read now and is worth another try. */
async function captionOf(mediaFile: string): Promise<string | null | undefined> {
  try {
    const file = metadataPathOf(mediaFile);
    const info = await lstat(file);
    if (!info.isFile() || info.size > METADATA_MAX_BYTES) return null;
    return postMetadataFromJson(await readFile(file, "utf8"))?.caption ?? null;
  } catch {
    return undefined;
  }
}

const WILDCARD = /[%_]/;
/** As LIKE compares: only A to Z without regard to case. */
const plainCase = (text: string) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/**
 * Posts whose text holds every word, as post keys by `folderKey` of their account. With an ESCAPE SQLite reads every text
 * instead of asking the trigram index, so a "%" or "_" in a word finds too much there and is looked for again here.
 */
export async function findCaptions(words: readonly string[]): Promise<Map<string, Set<string>>> {
  const found = new Map<string, Set<string>>();
  if (words.length === 0) return found;
  const db = await open();
  const where = words.map(() => "text LIKE ?").join(" AND ");
  const literal = words.filter((word) => WILDCARD.test(word)).map(plainCase);
  const columns = literal.length > 0 ? "account, post, text" : "account, post";
  for (const { account, post, text = "" } of db.prepare(`SELECT ${columns} FROM captions WHERE ${where}`).all(...words.map((word) => `%${word}%`)) as { account: string; post: string; text?: string }[]) {
    if (literal.length > 0) {
      const said = plainCase(text);
      if (!literal.every((word) => said.includes(word))) continue;
    }
    const posts = found.get(account);
    if (posts) posts.add(post);
    else found.set(account, new Set([post]));
  }
  return found;
}

/** Every account's captions as a mark that changes when they do, by `folderKey`, for a phone that keeps a copy of them. */
export async function captionStamps(): Promise<Map<string, string>> {
  if (!(await indexExists())) return new Map();
  const db = await open();
  // A text that changes gets a new row, and with it another sum of their numbers.
  const parts = [
    "SELECT account, COUNT(*) || '.' || TOTAL(rowid) || '.' || TOTAL(LENGTH(text)) AS stamp FROM captions GROUP BY account",
    "SELECT account, COUNT(*) || '.' || COUNT(url) || '.' || TOTAL(posted_at) AS stamp FROM told GROUP BY account",
  ].map((sql) => new Map((db.prepare(sql).all() as { account: string; stamp: string }[]).map(({ account, stamp }) => [account, stamp])));
  return new Map([...new Set(parts.flatMap((part) => [...part.keys()]))].map((account) => [account, parts.map((part) => part.get(account) ?? "").join("|")]));
}

/** All that is known of an account's posts. */
export async function captionRows(folder: string): Promise<CaptionRow[]> {
  if (!(await indexExists())) return [];
  const db = await open();
  const rows = new Map<string, CaptionRow>();
  for (const { post, text } of db.prepare("SELECT post, text FROM captions WHERE account = ?").all(folderKey(folder)) as { post: string; text: string }[]) rows.set(post, [post, text, null, null]);
  for (const { post, text, url, postedAt } of db.prepare("SELECT post, text, url, posted_at AS postedAt FROM told WHERE account = ?").all(folderKey(folder)) as { post: string; text: string | null; url: string | null; postedAt: number | null }[]) {
    rows.set(post, [post, text ?? rows.get(post)?.[1] ?? null, url, postedAt]);
  }
  return [...rows.values()];
}

/** Takes in what a phone's own downloads noted down. */
export async function tellCaptions(folder: string, posts: readonly { post: string; said: PostMetadata }[]): Promise<void> {
  if (posts.length === 0) return;
  const db = await open();
  write(db, () => posts.forEach(({ post, said }) => tell(db, folderKey(folder), post, said)));
}

export async function hasCaptions(): Promise<boolean> {
  return (await open()).prepare("SELECT 1 FROM captions LIMIT 1").get() !== undefined;
}

const indexExists = () => access(indexFile()).then(() => true, () => false);

/** A renamed account keeps what is known of it. Nothing is made or opened while there is no index. */
export async function renameCaptions(from: string, to: string): Promise<void> {
  if (folderKey(from) === folderKey(to)) return;
  if (!(await indexExists())) return;
  const db = await open();
  write(db, () => {
    for (const table of TABLES) db.prepare(`DELETE FROM ${table} WHERE account = ?`).run(folderKey(to));
    for (const table of TABLES) db.prepare(`UPDATE ${table} SET account = ? WHERE account = ?`).run(folderKey(to), folderKey(from));
  });
}

/** Windows can't delete or move a file that is open. */
export function closeCaptions(): void {
  const held = state();
  held.db?.close();
  held.db = null;
}

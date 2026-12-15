import "server-only";
import { access, lstat, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { postInfoOf } from "@grabberx/shared/lib/post-info";
import { METADATA_MAX_BYTES, metadataPathOf, postMetadataFromJson } from "@grabberx/shared/lib/post-metadata";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { folderKey } from "@/lib/update-spec";
import { readTree } from "@/server/media-tree";
import { mapLimit } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { gatherHome } from "@/server/store";

/**
 * The text of every saved post, in `captions.sqlite3`, read from the metadata files gallery-dl writes beside the
 * media (**Save metadata**). It is only a copy: deleting it costs one more read of those files.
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
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");
  db.exec("CREATE TABLE IF NOT EXISTS seen (account TEXT, post TEXT, PRIMARY KEY (account, post)) WITHOUT ROWID");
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
    if (!accounts.has(account)) forget(db, account);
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
    if (gone.length > 0) write(db, () => gone.forEach((post) => forget(db, account, post)));
    const fresh = [...posts].filter(([post]) => !seen.has(post));
    for (let start = 0; start < fresh.length; start += BATCH) {
      const texts = await mapLimit(fresh.slice(start, start + BATCH), READERS, async ([post, file]) => [post, await captionOf(file)] as const);
      write(db, () => {
        for (const [post, text] of texts) {
          if (text === undefined) continue;
          db.prepare("INSERT OR IGNORE INTO seen VALUES (?, ?)").run(account, post);
          if (text !== null) db.prepare("INSERT INTO captions (text, account, post) VALUES (?, ?, ?)").run(text, account, post);
        }
      });
    }
  }
}

function write(db: DatabaseSync, change: () => void): void {
  db.exec("BEGIN");
  try {
    change();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function forget(db: DatabaseSync, account: string, post?: string): void {
  for (const table of ["seen", "captions"]) {
    if (post === undefined) db.prepare(`DELETE FROM ${table} WHERE account = ?`).run(account);
    else db.prepare(`DELETE FROM ${table} WHERE account = ? AND post = ?`).run(account, post);
  }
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

/** Posts whose text holds every word, as post keys by `folderKey` of their account. */
export async function findCaptions(words: readonly string[]): Promise<Map<string, Set<string>>> {
  const db = await open();
  const found = new Map<string, Set<string>>();
  const where = words.map(() => "text LIKE ? ESCAPE '\\'").join(" AND ");
  const values = words.map((word) => `%${word.replace(/[\\%_]/g, "\\$&")}%`);
  for (const { account, post } of db.prepare(`SELECT account, post FROM captions WHERE ${where}`).all(...values) as { account: string; post: string }[]) {
    const posts = found.get(account);
    if (posts) posts.add(post);
    else found.set(account, new Set([post]));
  }
  return found;
}

export async function hasCaptions(): Promise<boolean> {
  return (await open()).prepare("SELECT 1 FROM captions LIMIT 1").get() !== undefined;
}

/** A renamed account keeps what was read. Nothing is made or opened when no search ever ran. */
export async function renameCaptions(from: string, to: string): Promise<void> {
  if (folderKey(from) === folderKey(to)) return;
  const exists = await access(indexFile()).then(() => true, () => false);
  if (!exists) return;
  const db = await open();
  write(db, () => {
    forget(db, folderKey(to));
    for (const table of ["seen", "captions"]) db.prepare(`UPDATE ${table} SET account = ? WHERE account = ?`).run(folderKey(to), folderKey(from));
  });
}

/** Windows can't delete or move a file that is open. */
export function closeCaptions(): void {
  const held = state();
  held.db?.close();
  held.db = null;
}

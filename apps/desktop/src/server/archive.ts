import "server-only";
import { randomBytes } from "node:crypto";
import { rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SITES } from "@grabberx/shared/lib/sites";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { storyArchivePrefix } from "@grabberx/shared/lib/stories";
import { archiveTipFromEntries, postTimesFromEntries } from "@grabberx/shared/lib/twitter-id";
import type { ArchiveTip } from "@grabberx/shared/lib/twitter-id";
import type { ArchiveEvidence } from "@/lib/folder-source";
import { retryTransient } from "@/server/fs-retry";
import { resolveAccountDir } from "@/server/paths";

/** At most this many archives' tips are remembered; Check for updates reads a fresh scratch copy each time. */
const TIP_CACHE_LIMIT = 512;
const tipCache = new Map<string, { stamp: string; scan: ArchiveScan }>();

interface ArchiveScan {
  tip: ArchiveTip | undefined;
  /** When the newest stored posts were made, newest first. Empty where ids carry no time. */
  postTimes: number[];
  /** Distinct sites that have at least one entry in this archive. */
  sites: SiteId[];
  /** It also holds entries of sites it can't name. */
  other: boolean;
  /** It holds stories or highlights. */
  stories: boolean;
}

const NOTHING: ArchiveScan = { tip: undefined, postTimes: [], sites: [], other: false, stories: false };

const SITE_PREFIX_RANGES: ReadonlyArray<readonly [SiteId, string, string]> = [
  ["x", "twitter", "twittes"],
  ["instagram", "instagram", "instagran"],
  ["bluesky", "bluesky", "blueskz"],
  ["pixiv", "pixiv", "pixiw"],
  ["reddit", "reddit", "reddiu"],
  ["tiktok", "tiktok", "tiktol"],
  ["url", "fapello", "fapellp"],
];

/**
 * What changes whenever gallery-dl writes to the archive: the file itself, and its write-ahead log if it has one.
 * `null` when there is no archive.
 */
export async function archiveStamp(file: string): Promise<string | null> {
  const [main, wal] = await Promise.all([
    stat(file).catch(() => null),
    stat(`${file}-wal`).catch(() => null),
  ]);
  if (!main?.isFile()) return null;
  const part = (info: typeof wal) => (info ? `${info.size}:${info.mtimeMs}:${info.ctimeMs}` : "-");
  return `${part(main)}|${part(wal)}`;
}

/**
 * Reads the newest stored post IDs from `<mediaRoot>/<folder>/archive.sqlite3`.
 *
 * Read-only. The one place that writes to an archive is `phone-sync.ts`, for a file a phone sent. Any missing, locked,
 * empty or unrecognized archive resolves to `undefined` so the update falls back safely.
 *
 * The scan is synchronous and walks every supported row, so its result is kept until the archive changes:
 * Update all, Check for updates and the scheduler read every account's tip, and most archives are unchanged.
 */
export async function readArchiveTip(
  mediaRoot: string,
  folder: string,
): Promise<ArchiveTip | undefined> {
  return (await scanOf(mediaRoot, folder)).tip;
}

/** When the account's newest stored posts were made, for how often it is worth asking for more. */
export async function readPostTimes(mediaRoot: string, folder: string): Promise<number[]> {
  return (await scanOf(mediaRoot, folder)).postTimes;
}

/** What the archive says about whose folder it is in. */
export async function readArchiveEvidence(mediaRoot: string, folder: string): Promise<ArchiveEvidence> {
  const { sites, other, stories } = await scanOf(mediaRoot, folder);
  return { sites, other, ...(stories ? { stories: true as const } : {}) };
}

/** Drops any cached archive scan for `folder`, e.g. after splitting its archive. */
export function invalidateArchiveCache(mediaRoot: string, folder: string): void {
  try {
    tipCache.delete(join(resolveAccountDir(mediaRoot, folder), "archive.sqlite3"));
  } catch {
    /* invalid folder name has no cache entry */
  }
}

/** Reads every raw entry from an archive file. Used by `account-split.ts` when separating mixed sites. */
export function readAllArchiveEntries(file: string): string[] {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
    const rows = db.prepare("SELECT entry FROM archive").all() as { entry: unknown }[];
    return rows.flatMap(({ entry }) => (typeof entry === "string" ? [entry] : []));
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}

/**
 * Writes a fresh gallery-dl archive containing `entries` and atomically replaces `file`.
 * Used by `account-split.ts` when separating a mixed-site folder into per-site folders.
 */
export async function writeArchiveFile(file: string, entries: readonly string[]): Promise<void> {
  const temp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(temp, { timeout: 30_000 });
    db.exec("CREATE TABLE IF NOT EXISTS archive (entry TEXT PRIMARY KEY) WITHOUT ROWID");
    db.exec("BEGIN");
    const insert = db.prepare("INSERT OR IGNORE INTO archive (entry) VALUES (?)");
    for (const entry of entries) insert.run(entry);
    db.exec("COMMIT");
    db.close();
    db = undefined;
    // Remove any stale WAL/SHM left by an older SQLite reader before swapping the main file.
    await unlink(`${file}-wal`).catch(() => {});
    await unlink(`${file}-shm`).catch(() => {});
    await retryTransient(() => rename(temp, file), { attempts: 3, delayMs: 150 });
  } catch (error) {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
    await unlink(temp).catch(() => {});
    throw error;
  }
}

async function scanOf(mediaRoot: string, folder: string): Promise<ArchiveScan> {
  let file: string;
  try {
    file = join(resolveAccountDir(mediaRoot, folder), "archive.sqlite3");
  } catch {
    return NOTHING;
  }

  const stamp = await archiveStamp(file);
  if (stamp === null) return NOTHING;
  const cached = tipCache.get(file);
  if (cached?.stamp === stamp) return cached.scan;

  const scan = scanArchive(file);
  tipCache.delete(file);
  tipCache.set(file, { stamp, scan });
  if (tipCache.size > TIP_CACHE_LIMIT) tipCache.delete(tipCache.keys().next().value!);
  return scan;
}

function scanArchive(file: string): ArchiveScan {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    // Range bounds hit the WITHOUT ROWID PRIMARY KEY index directly for each supported site prefix.
    const stmt = db.prepare(
      `SELECT entry FROM archive
       WHERE (entry >= 'fapello' AND entry < 'fapellp')
          OR (entry >= 'instagram0' AND entry < 'instagram:')
          OR (entry >= 'pixiv0' AND entry < 'pixiv:')
          OR (entry >= 'tiktok0' AND entry < 'tiktok:')
          OR (entry >= 'twitter0' AND entry < 'twitter:')`,
    );
    const entries = stmt.all().flatMap(({ entry }) => (typeof entry === "string" ? [entry] : []));
    const probe = db.prepare("SELECT 1 FROM archive WHERE entry >= ? AND entry < ? LIMIT 1");
    const sites: SiteId[] = [];
    for (const [site, low, high] of SITE_PREFIX_RANGES) {
      if (!sites.includes(site) && probe.get(low, high) !== undefined) sites.push(site);
    }
    const named = SITE_PREFIX_RANGES.map(() => "(entry >= ? AND entry < ?)").join(" OR ");
    const other = db.prepare(`SELECT 1 FROM archive WHERE NOT (${named}) LIMIT 1`).get(...SITE_PREFIX_RANGES.flatMap(([, low, high]) => [low, high]));
    // "instagramstory_…" (`storyArchivePrefix`): beside the ranges above, so no story counts as a post.
    const stories = SITES.some((site) => site.stories.length > 0 && probe.get(storyArchivePrefix(site.id), `${storyArchivePrefix(site.id)}:`) !== undefined);
    return { tip: archiveTipFromEntries(entries), postTimes: postTimesFromEntries(entries), sites, other: other !== undefined, stories };
  } catch {
    return NOTHING;
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}

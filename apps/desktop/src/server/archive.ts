import "server-only";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { archiveTipFromEntries, postTimesFromEntries } from "@grabberx/shared/lib/twitter-id";
import type { ArchiveTip } from "@grabberx/shared/lib/twitter-id";
import { resolveAccountDir } from "@/server/paths";

/** At most this many archives' tips are remembered; Check for updates reads a fresh scratch copy each time. */
const TIP_CACHE_LIMIT = 512;
const tipCache = new Map<string, { stamp: string; scan: ArchiveScan }>();

interface ArchiveScan {
  tip: ArchiveTip | undefined;
  /** When the newest stored posts were made, newest first. Empty where ids carry no time. */
  postTimes: number[];
}

const NOTHING: ArchiveScan = { tip: undefined, postTimes: [] };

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
    return { tip: archiveTipFromEntries(entries), postTimes: postTimesFromEntries(entries) };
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

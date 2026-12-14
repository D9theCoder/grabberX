import "server-only";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { archiveTipFromEntries } from "@grabberx/shared/lib/twitter-id";
import type { ArchiveTip } from "@grabberx/shared/lib/twitter-id";
import { resolveAccountDir } from "@/server/paths";

/** At most this many archives' tips are remembered; Check for updates reads a fresh scratch copy each time. */
const TIP_CACHE_LIMIT = 512;
const tipCache = new Map<string, { stamp: string; tip: ArchiveTip | undefined }>();

/**
 * What changes whenever gallery-dl writes to the archive: the file itself, and its write-ahead log if it has one.
 * `null` when there is no archive.
 */
async function archiveStamp(file: string): Promise<string | null> {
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
 * Strictly read-only: grabberX never opens an archive for writing. Any missing, locked,
 * empty or unrecognized archive resolves to `undefined` so the update falls back safely.
 *
 * The scan is synchronous and walks every supported row, so its result is kept until the archive changes:
 * Update all, Check for updates and the scheduler read every account's tip, and most archives are unchanged.
 */
export async function readArchiveTip(
  mediaRoot: string,
  folder: string,
): Promise<ArchiveTip | undefined> {
  let file: string;
  try {
    file = join(resolveAccountDir(mediaRoot, folder), "archive.sqlite3");
  } catch {
    return undefined;
  }

  const stamp = await archiveStamp(file);
  if (stamp === null) return undefined;
  const cached = tipCache.get(file);
  if (cached?.stamp === stamp) return cached.tip;

  const tip = scanArchiveTip(file);
  tipCache.delete(file);
  tipCache.set(file, { stamp, tip });
  if (tipCache.size > TIP_CACHE_LIMIT) tipCache.delete(tipCache.keys().next().value!);
  return tip;
}

function scanArchiveTip(file: string): ArchiveTip | undefined {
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
    const entries = function* (): Generator<string> {
      for (const row of stmt.iterate()) {
        const entry = (row as { entry?: unknown }).entry;
        if (typeof entry === "string") yield entry;
      }
    };
    return archiveTipFromEntries(entries());
  } catch {
    return undefined;
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}

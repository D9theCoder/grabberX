import "server-only";
import { lstat, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { gatherHome } from "@/server/store";

/** Folders of the state folder whose files are replaced through a temporary one. The caches sweep their own. */
const FOLDERS = ["", "runs", "index", "walks", "backups"];
/** What `writeAtomic` calls the file it is writing: the name, the process and twelve hex digits. */
const OURS = /.\.\d+\.[0-9a-f]{12}\.tmp$/;
/** No write takes this long, so nothing still writes to an older one. */
const STALE_MS = 60 * 60 * 1000;

/**
 * Deletes the half-written files of an app that was closed, or a PC that lost power, in the middle of a write. The file
 * each was meant to replace is still whole. Answers how many went.
 */
export async function removeStaleTemps(now = Date.now()): Promise<number> {
  let removed = 0;
  for (const folder of FOLDERS) {
    const dir = join(gatherHome(), folder);
    for (const name of (await readdir(dir).catch(() => [])).filter((name) => OURS.test(name))) {
      const info = await lstat(join(dir, name)).catch(() => null);
      if (!info?.isFile() || now - info.mtimeMs < STALE_MS) continue;
      await unlink(join(dir, name)).then(() => removed++, () => {});
    }
  }
  return removed;
}

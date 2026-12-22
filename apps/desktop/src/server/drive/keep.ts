import "server-only";
import { getCachedOrFetchDriveFile, isDriveFileCached, keptDriveFiles } from "@/server/drive/cache";
import { stopsThePass } from "@/server/drive/client";
import { getDriveSettings, perHome } from "@/server/drive/settings";
import { mapLimit, room } from "@/server/pool";

/** Files downloaded at once for accounts kept on this PC. */
const AT_ONCE = 8;
/** Next's `fetch` can hold a whole answer in memory, so the files on their way are held to this much together. */
const BYTES_AT_ONCE = 512 * 1024 * 1024;

export interface DriveKeepProgress {
  /** Files of the kept accounts, and how many of them are on this PC. */
  total: number;
  done: number;
  running: boolean;
  /** Files that couldn't be downloaded in the last pass. */
  failed: number;
}

const state = () =>
  perHome("drive.keep", () => ({
    running: null as Promise<void> | null,
    again: false,
    progress: { total: 0, done: 0, running: false, failed: 0 } as DriveKeepProgress,
  }));

/**
 * Downloads every file of the Drive-only accounts kept on this PC that isn't here yet. A pass asked for while one runs
 * runs after it, so a change made meanwhile is never missed. Nothing happens while Drive is off.
 */
export function keepDriveAccountsNow(): Promise<void> {
  const held = state();
  if (held.running) {
    held.again = true;
    return held.running;
  }
  held.running = (async () => {
    do {
      held.again = false;
      await pass().catch((error: unknown) => console.error("grabberX: could not keep Drive files on this PC.", error));
    } while (held.again);
  })().finally(() => {
    held.running = null;
    held.progress = { ...held.progress, running: false };
  });
  return held.running;
}

async function pass(): Promise<void> {
  const held = state();
  const settings = await getDriveSettings();
  if (!settings.enabled || settings.keepOnPc.length === 0) {
    held.progress = { total: 0, done: 0, running: false, failed: 0 };
    return;
  }
  const { entries } = await keptDriveFiles();
  const cached = await mapLimit(entries, 16, (entry) => isDriveFileCached(entry));
  const missing = entries.filter((_, index) => !cached[index]);
  held.progress = { total: entries.length, done: entries.length - missing.length, running: true, failed: 0 };
  const bytes = room(BYTES_AT_ONCE);
  let refused = false;
  await mapLimit(missing, AT_ONCE, async (entry) => {
    try {
      const fetched = await bytes(entry.size, async () => !refused && (await getCachedOrFetchDriveFile(entry)));
      if (!fetched) return;
      held.progress = { ...held.progress, done: held.progress.done + 1 };
    } catch (error) {
      // The rest would be refused too. The next sync pass starts this again.
      if (stopsThePass(error)) refused = true;
      held.progress = { ...held.progress, failed: held.progress.failed + 1 };
      console.error(`grabberX: could not keep ${entry.account}/${entry.path} on this PC.`, error);
    }
  });
}

export function driveKeepProgress(): DriveKeepProgress {
  return state().progress;
}

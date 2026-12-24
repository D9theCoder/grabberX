import "server-only";
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { driveFileToRemove, forgetDriveFile, listDriveRemovals, unhideDriveFiles } from "@/server/drive/catalog";
import { trashDriveFile } from "@/server/drive/client";
import { listDevices } from "@/server/mobile/devices";
import { resolveAccountDir } from "@/server/paths";
import { globalSingleton } from "@/server/singleton";

/**
 * Google Drive follows what the user deletes, once every device is done with a file (ADR-21): it is gone from this PC,
 * and no paired phone that downloads by itself has its own copy. What a phone only keeps to open offline doesn't count.
 * A phone that hasn't said yet holds the file back. Only what was deleted in grabberX is ever removed: a file that is
 * merely missing (another drive, a moved library) is shown as on Drive only.
 */

/** Long enough for Undo. A file brought back later is uploaded again. */
const WAIT_MS = 2 * 60_000;
const ASKED_AT_ONCE = 500;

interface PhoneAnswers {
  /** By the file's id and when it was deleted, so a file deleted twice is asked about twice. */
  held: Map<string, boolean>;
  asked: { stamp: string; keys: string[] } | null;
}
const phones = () => globalSingleton("drive-removals", () => new Map<string, PhoneAnswers>());

type Removal = Awaited<ReturnType<typeof listDriveRemovals>>[number];
const keyOf = ({ account, path, at }: Removal) => `${at}|${account}/${path}`;

/**
 * One round of asking a phone. Called without a stamp it starts over with what the phone still had; with one, `held` are
 * the places in the last list of the files it has. Answers the next files to look for, none when the phone has said all.
 */
export async function askPhone(phone: string, stamp?: string, held: readonly number[] = []): Promise<{ stamp: string; ids: string[] }> {
  const known: PhoneAnswers = phones().get(phone) ?? { held: new Map(), asked: null };
  phones().set(phone, known);
  if (stamp === undefined) for (const [key, has] of known.held) if (has) known.held.delete(key);
  if (known.asked && known.asked.stamp === stamp) {
    const has = new Set(held);
    known.asked.keys.forEach((key, index) => known.held.set(key, has.has(index)));
  }
  const removals = await listDriveRemovals();
  const current = new Set(removals.map(keyOf));
  for (const key of known.held.keys()) if (!current.has(key)) known.held.delete(key);
  const next = removals.filter((item) => !known.held.has(keyOf(item))).slice(0, ASKED_AT_ONCE);
  known.asked = { stamp: randomUUID(), keys: next.map(keyOf) };
  return { stamp: known.asked.stamp, ids: next.map(({ account, path }) => `${account}/${path}`) };
}

/** Whether no phone has the file. Only a phone that may download can have files of its own that the PC got. */
function isFreeOnPhones(removal: Removal): boolean {
  return listDevices()
    .filter((device) => device.canDownload && !device.expired)
    .every((device) => phones().get(device.id)?.held.get(keyOf(removal)) === false);
}

/** Moves the copies that nothing needs any more to Drive's trash. Runs in a sync pass, after `complete` listings of Drive. */
export async function applyDriveRemovals(mediaRoot: string, complete: boolean, signal: AbortSignal): Promise<void> {
  for (const removal of await listDriveRemovals()) {
    if (signal.aborted) return;
    const { account, path, at } = removal;
    if (Date.now() - at < WAIT_MS) continue;
    const here = await stat(join(resolveAccountDir(mediaRoot, account), path)).then(() => true, (error: NodeJS.ErrnoException) => (error.code === "ENOENT" || error.code === "ENOTDIR" ? false : null));
    // It came back, or the disk can't say.
    if (here === null) continue;
    const file = await driveFileToRemove(account, path);
    if (here || (!file && complete)) {
      await unhideDriveFiles(account, [path]);
      continue;
    }
    if (!file || !isFreeOnPhones(removal)) continue;
    await trashDriveFile(file.fileId, signal);
    await forgetDriveFile(account, path);
  }
}

const timer = () => globalSingleton("drive-removals.timer", () => ({ at: null as NodeJS.Timeout | null }));

/** A pass soon after something was deleted, rather than at the next regular one. */
export function removeFromDriveSoon(delay = WAIT_MS + 5_000): void {
  const held = timer();
  if (held.at) clearTimeout(held.at);
  held.at = setTimeout(() => {
    held.at = null;
    // Loaded late: the engine reads the library, which reads this.
    void import("@/server/drive/commands").then(({ requestDriveSync }) => requestDriveSync()).catch((error: unknown) => console.warn("grabberX: could not start a Google Drive sync.", error));
  }, delay);
  held.at.unref();
}

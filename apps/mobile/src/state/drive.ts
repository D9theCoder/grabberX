/**
 * Google Drive without the PC: what the PC lets this phone read there, and the list of it (ADR-37). The sign-in and the
 * keys stay on the native side; nothing here ever sees them.
 */
import { File, Paths } from "expo-file-system";
import { useSyncExternalStore } from "react";
import { acceptDriveGrant, drivePublicKey, driveViewerAvailable, forgetDriveGrant, listDrivePage, readDriveGrant } from "../../modules/drive-viewer";
import type { DriveGrantState } from "../../modules/drive-viewer";
import { fetchDriveGrant } from "../core/api";
import type { Session } from "../core/api";
import { driveFilesOf, withoutHidden } from "../core/drive-files";
import type { DriveFile, DriveProblem, NativeDriveItem } from "../core/drive-files";

interface DriveState {
  /** The PC handed this phone access to Drive, and hasn't taken it back. */
  held: boolean;
  /** Null until it has been listed once. */
  files: readonly DriveFile[] | null;
  /** Why the last try at something didn't work. */
  problem: DriveProblem | null;
  /** The PC's own words for why it gave no access. */
  refused: string | null;
  /** The PC couldn't be reached the last time the phone asked, this run of the app or an earlier one. */
  lastAway: boolean;
}

const NOTHING: DriveState = { held: false, files: null, problem: null, refused: null, lastAway: false };
/** The PC is asked whether anything changed at most this often, and Google for a new list. */
const GRANT_EVERY_MS = 60_000;
const LIST_EVERY_MS = 10 * 60_000;
const LIST_AGAIN_MS = 60_000;

let state = NOTHING;
let grant: DriveGrantState | null = null;
let askedAt = 0;
let listedAt = 0;
let listing: Promise<void> | null = null;
/** Nothing is left to delete, so a switch that stays off isn't acted on at every refresh. */
let clean = false;
/** Raised by forgetting only, so an answer still on its way keeps nothing. */
let generation = 0;
/** Raised by forgetting and by new access, so a listing asked for with the old one is dropped. */
let listGeneration = 0;
/** One change to what is held at a time: a late answer must not undo a switch turned off after it was asked for. */
let turn: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();

function set(change: Partial<DriveState>) {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useDrive = (): DriveState => useSyncExternalStore(subscribe, () => state);

// In the cache, which Android leaves out of its backups: Drive can always be asked again.
const listFile = () => new File(Paths.cache, "drive-files.json");
/** There while the PC couldn't be reached the last time the phone asked, so the next start can show Drive at once. */
const awayFile = () => new File(Paths.cache, "drive-away");

async function savedFiles(): Promise<DriveFile[] | null> {
  try {
    const file = listFile();
    const saved = file.exists ? (JSON.parse(await file.text()) as { root?: string; files?: DriveFile[] }) : null;
    return saved?.root === grant?.rootFolderId && Array.isArray(saved?.files) ? saved.files : null;
  } catch {
    return null;
  }
}

async function saveFiles(root: string, files: readonly DriveFile[]) {
  const file = listFile();
  if (!file.exists) file.create();
  await file.write(JSON.stringify({ root, files }));
}

function deleteSaved() {
  try {
    const file = listFile();
    if (file.exists) file.delete();
  } catch (error) {
    console.warn("Couldn't delete the list of Google Drive.", error);
  }
}

/** Reads what the phone holds from before. */
export async function startDrive(): Promise<void> {
  if (!driveViewerAvailable) return;
  try {
    grant = await readDriveGrant();
    if (grant) set({ held: true, files: await savedFiles(), lastAway: awayFile().exists });
  } catch (error) {
    console.warn("Couldn't read this phone's Drive access.", error);
  }
}

/** Notes whether the PC answered, for the next start of the app. Writes only when that changed. */
export function noteAway(away: boolean): void {
  if (!driveViewerAvailable || state.lastAway === away) return;
  set({ lastAway: away });
  try {
    const file = awayFile();
    if (away && !file.exists) file.create();
    else if (!away && file.exists) file.delete();
  } catch (error) {
    console.warn("Couldn't note whether the PC answered.", error);
  }
}

async function drop(everything: boolean) {
  generation += 1;
  listGeneration += 1;
  grant = null;
  listing = null;
  listedAt = 0;
  askedAt = 0;
  set(NOTHING);
  deleteSaved();
  try {
    if (awayFile().exists) awayFile().delete();
  } catch {
    // Only a hint for the next start.
  }
  await forgetDriveGrant(everything);
}

/**
 * Follows the PC, each time it has said what this phone may do: fetches the access while the switch is on, and deletes
 * the sign-in and keys from the phone as soon as it is off.
 */
export function syncDriveAccess(session: Session, allowed: boolean): Promise<void> {
  if (!driveViewerAvailable) return Promise.resolve();
  const started = generation;
  const job = turn.then(async () => {
    if (started !== generation) return;
    if (!allowed) {
      if (!clean) await drop(false);
      clean = true;
      return;
    }
    clean = false;
    if (Date.now() - askedAt < GRANT_EVERY_MS) return;
    askedAt = Date.now();
    const key = await drivePublicKey();
    // Google refused what is held, so it is asked for whole again rather than only when it changed.
    const answer = await fetchDriveGrant(session, key, grant && !grant.expired && state.problem !== "expired" ? grant.id : null);
    if (started !== generation) return;
    if ("refused" in answer) {
      await drop(false);
      askedAt = Date.now();
      set({ refused: answer.refused });
    } else if (answer.sealed) {
      const next = await acceptDriveGrant(answer.sealed);
      // Unpaired while it was being opened: what was just written must go too.
      if (started !== generation) return forgetDriveGrant(true);
      const sameFolder = next !== null && next.rootFolderId === grant?.rootFolderId;
      grant = next;
      // A listing under way was asked for with the old access and would bring back what is hidden now.
      listGeneration += 1;
      listing = null;
      listedAt = 0;
      const files = next && sameFolder && state.files ? withoutHidden(state.files, next.hidden) : null;
      set({ held: next !== null, files, refused: null, problem: null });
      if (next && files) await saveFiles(next.rootFolderId, files);
      else deleteSaved();
    }
  });
  turn = job.catch((error: unknown) => {
    // Out of reach again, or a PC that answered oddly. What is held stays until the PC says otherwise.
    if (started === generation) console.warn("Couldn't ask the PC for Drive access.", error instanceof Error ? error.message : "");
  });
  return turn.then(() => {});
}

/** Lists Drive again if the list is old. `force` for someone who asked. */
export function listDrive(force = false): Promise<void> {
  const current = grant;
  if (!current || !driveViewerAvailable) return Promise.resolve();
  if (listing) return listing;
  const wait = state.problem === null && state.files ? LIST_EVERY_MS : LIST_AGAIN_MS;
  if (!force && Date.now() - listedAt < wait) return Promise.resolve();
  const started = listGeneration;
  listedAt = Date.now();
  const job = (async () => {
    const items: NativeDriveItem[] = [];
    let pageToken: string | null = null;
    do {
      const page = await listDrivePage(pageToken);
      if (started !== listGeneration) return;
      // Half a list would take files off the screen, so the one before stays.
      if (page.error) return set({ problem: page.error });
      items.push(...(page.files ?? []));
      pageToken = page.nextPageToken ?? null;
    } while (pageToken);
    const files = driveFilesOf(items, current.rootFolderId, current.hidden);
    set({ files, problem: null });
    await saveFiles(current.rootFolderId, files);
    // Forgotten while it was being written.
    if (!grant) deleteSaved();
  })()
    .catch((error: unknown) => {
      console.warn("Couldn't list Google Drive.", error);
      if (started === listGeneration) set({ problem: "failed" });
    })
    .finally(() => {
      if (listing === job) listing = null;
    });
  listing = job;
  return job;
}

/** For unpairing: the access, this phone's key pair and the list all go. */
export async function forgetDrive(): Promise<void> {
  if (driveViewerAvailable) await drop(true);
}

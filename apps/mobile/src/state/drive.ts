/**
 * Google Drive without the PC: what the PC lets this phone read there, and the list of it (ADR-37). The sign-in and the
 * keys stay on the native side; nothing here ever sees them.
 */
import { File, Paths } from "expo-file-system";
import { useSyncExternalStore } from "react";
import {
  acceptDriveGrant,
  driveChangesAvailable,
  driveChangesPage,
  drivePublicKey,
  driveStartToken,
  driveViewerAvailable,
  forgetDriveGrant,
  listDrivePage,
  readDriveGrant,
} from "../../modules/drive-viewer";
import type { DriveGrantState } from "../../modules/drive-viewer";
import { fetchDriveGrant } from "../core/api";
import type { Session } from "../core/api";
import { applyDriveChanges, driveFilesOf, withoutHidden } from "../core/drive-files";
import type { DriveFile, DriveProblem, NativeDriveChange, NativeDriveItem } from "../core/drive-files";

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
/** With only what changed to read, one small request, Drive is looked at this often instead. */
const CHANGES_EVERY_MS = 3 * 60_000;
const LIST_AGAIN_MS = 60_000;

let state = NOTHING;
let grant: DriveGrantState | null = null;
/** Deduplicates loading the grant from AndroidKeyStore once per generation. */
let grantJob: Promise<DriveGrantState | null> | null = null;
/** Deduplicates loading cached `drive-files.json` when the phone goes away. */
let filesJob: Promise<void> | null = null;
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

async function readSavedFilesRaw(): Promise<{ root?: string; files?: DriveFile[] } | null> {
  try {
    const file = listFile();
    return file.exists ? (JSON.parse(await file.text()) as { root?: string; files?: DriveFile[] }) : null;
  } catch {
    return null;
  }
}

function filesMatching(saved: { root?: string; files?: DriveFile[] } | null, rootFolderId: string): DriveFile[] | null {
  return saved?.root === rootFolderId && Array.isArray(saved.files) ? saved.files : null;
}

async function saveFiles(root: string, files: readonly DriveFile[]) {
  await writeJson(listFile(), { root, files });
}

/**
 * What Drive listed as it came, folders included, and where its list of changes was last read to: what a look at only
 * what changed builds on. In files apart from the list the screens use, so a look that finds nothing writes nothing,
 * and one that does rewrites the large file once.
 */
const itemsFile = () => new File(Paths.cache, "drive-items.json");
const tokenFile = () => new File(Paths.cache, "drive-changes.json");

/** Held once read, as the next look needs them again. */
let lastLook: { root: string; items: readonly NativeDriveItem[]; token: string } | null = null;

async function writeJson(file: File, value: unknown) {
  if (!file.exists) file.create();
  await file.write(JSON.stringify(value));
}

async function readJson<T>(file: File): Promise<T | null> {
  try {
    return file.exists ? (JSON.parse(await file.text()) as T) : null;
  } catch {
    return null;
  }
}

async function savedChanges(root: string): Promise<typeof lastLook> {
  if (lastLook?.root === root) return lastLook;
  const token = await readJson<{ root?: string; token?: string }>(tokenFile());
  if (token?.root !== root || typeof token.token !== "string") return null;
  const items = await readJson<{ root?: string; items?: NativeDriveItem[] }>(itemsFile());
  if (items?.root !== root || !Array.isArray(items.items)) return null;
  lastLook = { root, items: items.items, token: token.token };
  return lastLook;
}

/** Items first: a token saved without them would skip what they missed, while the reverse only reads a change twice. */
async function saveChanges(root: string, items: readonly NativeDriveItem[] | null, token: string) {
  if (items) await writeJson(itemsFile(), { root, items });
  await writeJson(tokenFile(), { root, token });
}

function deleteSaved() {
  lastLook = null;
  for (const file of [listFile, itemsFile, tokenFile]) {
    try {
      const at = file();
      if (at.exists) at.delete();
    } catch (error) {
      console.warn("Couldn't delete the list of Google Drive.", error);
    }
  }
}

/** Reads the saved Drive grant once (off the critical path when starting at home). */
export function ensureDriveGrant(): Promise<DriveGrantState | null> {
  if (!driveViewerAvailable) return Promise.resolve(null);
  if (grant) return Promise.resolve(grant);
  const started = generation;
  grantJob ??= readDriveGrant()
    .then((found) => {
      if (started !== generation) return null;
      grant = found;
      if (found && !state.held) set({ held: true, lastAway: awayFile().exists });
      return found;
    })
    .catch((error) => {
      console.warn("Couldn't read this phone's Drive access.", error);
      if (started === generation) grantJob = null;
      return null;
    });
  return grantJob;
}

/** Loads the cached Drive file list when needed (e.g. after switching away from the PC). */
function loadSavedFilesIfNeeded(): void {
  if (!driveViewerAvailable || state.files !== null || filesJob) return;
  const started = listGeneration;
  filesJob = (async () => {
    const [foundGrant, raw] = await Promise.all([ensureDriveGrant(), readSavedFilesRaw()]);
    if (started !== listGeneration || !foundGrant || state.files !== null) return;
    const files = filesMatching(raw, foundGrant.rootFolderId);
    if (files) set({ held: true, files });
  })()
    .catch(() => {})
    .finally(() => {
      filesJob = null;
    });
}

/**
 * Startup path for Drive: when the PC couldn't be reached last time (`drive-away`), reads the grant and cached Drive
 * list in parallel so Drive shows on the first frame (ADR-37). When the PC was reachable, returns immediately so
 * startup doesn't wake AndroidKeyStore or parse megabytes of `drive-files.json` that won't be shown.
 */
export async function bootDrive(): Promise<void> {
  if (!driveViewerAvailable) return;
  if (!awayFile().exists) return;
  await startDrive();
}

/** Reads what the phone holds from before (grant and cached Drive file list in parallel). */
export async function startDrive(): Promise<void> {
  if (!driveViewerAvailable) return;
  const started = generation;
  try {
    const away = awayFile().exists;
    const [foundGrant, raw] = await Promise.all([ensureDriveGrant(), readSavedFilesRaw()]);
    if (started !== generation || !foundGrant) return;
    set({ held: true, files: filesMatching(raw, foundGrant.rootFolderId), lastAway: away });
  } catch (error) {
    console.warn("Couldn't read this phone's Drive access.", error);
  }
}

/** Notes whether the PC answered, for the next start of the app. Writes only when that changed. */
export function noteAway(away: boolean): void {
  if (!driveViewerAvailable) return;
  if (away) loadSavedFilesIfNeeded();
  if (state.lastAway === away) return;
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
  grantJob = null;
  filesJob = null;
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
    await ensureDriveGrant();
    if (started !== generation) return;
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
      grantJob = Promise.resolve(next);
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

/** Reads Drive again if what is held is old: only what changed when the phone knows where it last looked. `force` for someone who asked. */
export async function listDrive(force = false): Promise<void> {
  if (!driveViewerAvailable) return;
  const current = grant ?? (await ensureDriveGrant());
  if (!current) return;
  if (listing) return listing;
  const every = lastLook?.root === current.rootFolderId ? CHANGES_EVERY_MS : LIST_EVERY_MS;
  const wait = state.problem === null && state.files ? every : LIST_AGAIN_MS;
  if (!force && Date.now() - listedAt < wait) return Promise.resolve();
  const started = listGeneration;
  listedAt = Date.now();
  const root = current.rootFolderId;
  const show = async (items: readonly NativeDriveItem[], token: string | null) => {
    const files = driveFilesOf(items, root, current.hidden);
    set({ files, problem: null });
    await saveFiles(root, files);
    if (token !== null) {
      lastLook = { root, items, token };
      await saveChanges(root, items, token);
    }
  };
  const job = (async () => {
    const before = driveChangesAvailable() ? await savedChanges(root) : null;
    if (started !== listGeneration) return;
    if (before) {
      const read = await readChanges(before.token, started);
      if (read === "dropped") return;
      if (read !== "stale") {
        if ("problem" in read) return set({ problem: read.problem });
        const items = applyDriveChanges(before.items, read.changes);
        if (items !== before.items) await show(items, read.token);
        else if (read.token !== before.token) {
          lastLook = { ...before, token: read.token };
          await saveChanges(root, null, read.token);
        }
        if (state.problem !== null) set({ problem: null });
        return;
      }
    }
    // Where the changes start is asked first, so whatever changes during the list is read next time.
    let token: string | null = null;
    if (driveChangesAvailable()) {
      const start = await driveStartToken();
      if (started !== listGeneration) return;
      if (start.error) return set({ problem: start.error });
      token = start.token;
    }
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
    await show(items, token);
  })()
    .then(() => {
      // Forgotten while it was being written.
      if (!grant) deleteSaved();
    })
    .catch((error: unknown) => {
      console.warn("Couldn't read Google Drive.", error);
      if (started === listGeneration) set({ problem: "failed" });
    })
    .finally(() => {
      if (listing === job) listing = null;
    });
  listing = job;
  return job;
}

/** Every page of what changed since `token`, or why it couldn't be read. */
async function readChanges(
  token: string,
  started: number,
): Promise<{ changes: NativeDriveChange[]; token: string } | { problem: DriveProblem } | "stale" | "dropped"> {
  const changes: NativeDriveChange[] = [];
  let pageToken = token;
  for (;;) {
    const page = await driveChangesPage(pageToken);
    if (started !== listGeneration) return "dropped";
    if (page.error === "stale") return "stale";
    if (page.error) return { problem: page.error };
    changes.push(...(page.changes ?? []));
    if (page.newStartPageToken) return { changes, token: page.newStartPageToken };
    if (!page.nextPageToken) return "stale";
    pageToken = page.nextPageToken;
  }
}

/**
 * For unpairing: the access, this phone's key pair and the list all go. `keepPair` when another PC was just paired with,
 * which may know this phone by that pair already.
 */
export async function forgetDrive(keepPair = false): Promise<void> {
  if (driveViewerAvailable) await drop(!keepPair);
}

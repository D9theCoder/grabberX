/**
 * The videos this phone smooths itself, kept as smooth copies of their own when Settings → Motion says to: which wait,
 * the one being made, and when one is tried. Made one at a time, in the background, while no video is smoothed for the
 * screen, and with "Only while charging" while the phone is plugged in. Each copy joins the played smooth videos, under
 * their limit, and "Which copy wins" decides between it and the PC's.
 */
import { File, Paths } from "expo-file-system";
import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { cancelExport, copyStatus, exportSmoothed, savesPhoneCopies } from "../../modules/smooth-motion";
import type { Session } from "../core/api";
import { afterOutcome, EMPTY_QUEUE, failed, gaveUpOn, givenUp, parseQueue, waitingLine, withJob, withoutJob } from "../core/phone-copies";
import type { PhoneJob, PhoneJobFile, PhoneOutcome, PhoneQueue } from "../core/phone-copies";
import { copyFileOf, phoneCopyId, phoneCopyWanted } from "../core/smooth-copies";
import { wholeSource } from "./keep";
import { currentSmooth, exportOptions, phoneMadeWith } from "./smooth";
import { cachedCopiesNow, notePlayedCopy, removedByHand } from "./smooth-copies";

const queueFile = () => new File(Paths.document, "smooth-exports.json");

let queue: PhoneQueue | null = null;

function readQueue(): PhoneQueue {
  if (queue) return queue;
  try {
    const at = queueFile();
    queue = parseQueue(at.exists ? at.textSync() : null);
  } catch (error) {
    console.warn("Couldn't read the videos waiting to be saved smoothed.", error);
    queue = EMPTY_QUEUE;
  }
  return queue;
}

function writeQueue(next: PhoneQueue) {
  queue = next;
  try {
    const at = queueFile();
    if (next.jobs.length === 0 && Object.keys(next.givenUp).length === 0) {
      if (at.exists) at.delete();
    } else {
      if (!at.exists) at.create();
      at.write(JSON.stringify(next));
    }
  } catch (error) {
    console.warn("Couldn't note the videos waiting to be saved smoothed.", error);
  }
  notify();
}

interface Status {
  waiting: number;
  /** How far the one being made is, 0 to 1, or null while none is. */
  making: number | null;
  /** What the last try waited for. */
  blocked: PhoneOutcome | null;
}

let status: Status = { waiting: 0, making: null, blocked: null };
const listeners = new Set<() => void>();

function notify(change: Partial<Omit<Status, "waiting">> = {}) {
  status = { ...status, ...change, waiting: readQueue().jobs.length };
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** A quiet line on how the videos waiting stand, for under the setting; null while none wait. */
export function usePhoneCopiesLine(): string | null {
  const { waiting, making, blocked } = useSyncExternalStore(subscribe, () => status);
  return waitingLine(waiting, making, blocked);
}

/** The name of the one being made. */
let making: string | null = null;
let trying = false;
let timer: ReturnType<typeof setTimeout> | null = null;

/** How often waiting videos are tried while they wait for the charger, a smoothed video to end, or the phone to cool. */
const RETRY_MS = 30_000;
/** After a change of setting stopped one: the next try's own check says whether it may go on. */
const RETRY_SOON_MS = 1_000;

/** The settings a copy is made at, so a video given up on at some is tried again at others. */
const settingsNow = () => JSON.stringify(exportOptions());

/** Who the PC is and whether it can be reached, as the library last said, for the videos that come from it. */
let context: { session: Session | null; away: boolean } = { session: null, away: true };
let watching = false;

/** Told whenever the session or the PC's reach changes, so waiting videos are tried when they can be. */
export function setPhoneCopyContext(session: Session | null, away: boolean): void {
  context = { session, away };
  if (!watching) {
    watching = true;
    // Tried again when the app comes back, as timers don't run while it is away.
    AppState.addEventListener("change", (state) => {
      if (state === "active") void tryWaiting();
    });
  }
  void tryWaiting();
}

/**
 * Notes that this phone smoothed `file` for the screen a moment, so its smoothing is kept as a copy of its own when the
 * setting says to and the rules allow: not when a copy of it is cached on purpose, nor when the phone has one already,
 * nor with "Prefer PC" when the PC's is here, nor once it was removed by hand.
 */
export function notePhoneSmoothed(session: Session, file: PhoneJobFile): void {
  if (!savesPhoneCopies) return;
  const { keepPhone, copyWinner } = currentSmooth();
  if (keepPhone === "off") return;
  const id = phoneCopyId(copyFileOf(file));
  if (making === id || removedByHand(id) || gaveUpOn(readQueue(), id, settingsNow())) return;
  if (!phoneCopyWanted(cachedCopiesNow(), copyFileOf(file), copyWinner)) return;
  if (!context.session) context = { ...context, session };
  const { id: fileId, account, folder, filename, v, size } = file;
  const next = withJob(readQueue(), { id, file: { id: fileId, account, folder, filename, v, size }, addedAt: Date.now(), tries: 0 });
  if (next !== readQueue()) writeQueue(next);
  void tryWaiting();
}

/**
 * Stops the one being made and forgets those waiting: for the setting turned off, the played videos cleared, or
 * unpairing. With `keep`, only the one being made stops, and it is tried again, for a change that may let it go on
 * differently (only while charging, now).
 */
export function stopPhoneCopies({ keep = false }: { keep?: boolean } = {}): void {
  cancelExport();
  if (!keep) writeQueue({ ...readQueue(), jobs: [] });
  notify({ blocked: null });
  if (keep) schedule(RETRY_SOON_MS);
}

/** Tries the waiting videos again now, after a change of setting that may let them go ahead. */
export function retryPhoneCopies(): void {
  void tryWaiting();
}

/** For unpairing: nothing of the PC's videos may stay, nor what was given up on. */
export function forgetPhoneCopies(): void {
  cancelExport();
  writeQueue(EMPTY_QUEUE);
  context = { session: null, away: true };
}

function schedule(ms: number) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void tryWaiting();
  }, ms);
}

/** Where a video is read from: the nearest whole copy of it. Null while it can only come from a PC out of reach. */
function sourceOf(session: Session, file: PhoneJobFile) {
  const source = wholeSource(session, file);
  return context.away && source.uri.startsWith(session.baseUrl) ? null : source;
}

/** Tries the waiting videos, one at a time, until one has to wait. */
async function tryWaiting(): Promise<void> {
  if (trying || !savesPhoneCopies) return;
  trying = true;
  try {
    while (true) {
      const next = await tryOne();
      if (next === "stop") break;
    }
  } finally {
    trying = false;
  }
  if (readQueue().jobs.length > 0) schedule(RETRY_MS);
}

async function tryOne(): Promise<"next" | "stop"> {
  const { keepPhone, copyWinner } = currentSmooth();
  const waiting = readQueue().jobs;
  if (keepPhone === "off") {
    if (waiting.length > 0) writeQueue({ ...readQueue(), jobs: [] });
    return "stop";
  }
  const session = context.session;
  if (!session || waiting.length === 0) return "stop";
  const settings = settingsNow();
  const options = exportOptions();
  // Whether each may still be made: a copy may have been cached, removed or replaced since it was noted.
  for (const job of waiting) {
    if (options === null) {
      writeQueue(givenUp(readQueue(), job.id, settings));
      return "next";
    }
    if (removedByHand(job.id) || !phoneCopyWanted(cachedCopiesNow(), copyFileOf(job.file), copyWinner)) {
      writeQueue(withoutJob(readQueue(), job.id));
      return "next";
    }
  }
  const job = waiting.find((entry) => sourceOf(session, entry.file) !== null);
  if (!job || !options) return "stop";
  return make(session, job, options, keepPhone === "charging", settings);
}

async function make(session: Session, job: PhoneJob, options: NonNullable<ReturnType<typeof exportOptions>>, chargingOnly: boolean, settings: string): Promise<"next" | "stop"> {
  const source = sourceOf(session, job.file)!;
  making = job.id;
  notify({ making: 0, blocked: null });
  try {
    const outcome = await exportSmoothed(source.uri, source.headers, job.id, options, chargingOnly, (share) => {
      if (status.making === null || share > status.making) notify({ making: share });
    });
    const after = afterOutcome(outcome);
    if (after === "wait") {
      notify({ making: null, blocked: outcome });
      return "stop";
    }
    if (outcome === "kept") {
      const { account, path, version } = copyFileOf(job.file);
      const bytes = (await copyStatus(job.id))?.size ?? null;
      await notePlayedCopy({ id: job.id, account, path, version, madeWith: phoneMadeWith(), bytes, addedAt: Date.now() });
    }
    writeQueue(after === "giveUp" ? givenUp(readQueue(), job.id, settings) : withoutJob(readQueue(), job.id));
    notify({ making: null });
    return "next";
  } catch (error) {
    console.warn("Couldn't save a video smoothed on this phone.", error);
    writeQueue(failed(readQueue(), job.id, settings));
    notify({ making: null });
    // Tried again later, not straight away, so a failure that repeats doesn't keep the graphics card busy.
    return "stop";
  } finally {
    making = null;
  }
}

/** How long a video is smoothed on screen before its smoothing is kept, so one only swiped past isn't. */
const NOTE_AFTER_MS = 3000;

/**
 * Notes `file`, a video this phone is smoothing for the screen from the original, once it has been on screen a moment,
 * so its smoothing is kept as a copy of its own when Settings → Motion says to. Null while none is.
 */
export function usePhoneSmoothed(session: Session | null, file: PhoneJobFile | null): void {
  const key = session && file ? `${file.id}|${file.v}` : null;
  useEffect(() => {
    if (key === null || !session || !file) return;
    const timer = setTimeout(() => notePhoneSmoothed(session, file), NOTE_AFTER_MS);
    return () => clearTimeout(timer);
    // The file's other fields are only what is written down of it.
  }, [key, session]);
}

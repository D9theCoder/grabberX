/** The changes that wait for the PC, on the phone's disk until the PC has answered each (ADR-60). */
import { useSyncExternalStore } from "react";
import type { QueuedChange, QueuedOutcome } from "@grabberx/shared/lib/queued-changes";
import { ApiError, sendChange } from "../core/api";
import type { Session } from "../core/api";
import { allowed, nameShown, NO_QUEUE, nextToSend, parseQueue, settled, withChange, withoutEntry } from "../core/pc-queue";
import type { PcQueue, QueueEntry } from "../core/pc-queue";
import { readDocNow, writeDocNow } from "./storage";

export const QUEUE_FILE = "pc-queue.json";

let queue: PcQueue | null = null;
/** The PC answered, and is from before it could take these. They wait until it is updated. */
let tooOld = false;
const listeners = new Set<() => void>();

const newId = () => Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");

export const queueNow = (): PcQueue => (queue ??= readDocNow(QUEUE_FILE, parseQueue));

function setQueue(next: PcQueue): void {
  if (next === queueNow()) return;
  queue = next;
  // At once: Android may end the app right after.
  writeDocNow(QUEUE_FILE, JSON.stringify(next));
  tell();
}
function tell() {
  for (const listener of listeners) listener();
}

export const onQueueChange = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useQueue = (): PcQueue => useSyncExternalStore(onQueueChange, queueNow);
/** The name a folder gets once the PC is back, or the one it has. */
export const useNameShown = (folder: string): string => useSyncExternalStore(onQueueChange, () => nameShown(queueNow(), folder));

/** Folders the PC gave their new name since the app started, for a screen that still shows the old one. */
const renamed = new Map<string, string>();
export const useRenamedTo = (folder: string): string | undefined => useSyncExternalStore(onQueueChange, () => renamed.get(folder));

export const useQueueTooOld = (): boolean => useSyncExternalStore(onQueueChange, () => tooOld);

/** Answers how to take it back. `own`: this phone's own copies of what is deleted, by path. */
export function queueChange(change: QueuedChange, own?: readonly string[]): () => void {
  const before = queueNow();
  setQueue(withChange(before, change, Date.now(), newId, own));
  const after = queueNow();
  // As it was, with what this one took the place of, unless something else happened since.
  return () => setQueue(queueNow() === after ? before : queueNow().filter((entry) => before.includes(entry) || !after.includes(entry)));
}
/** The person took it back, or gave up on it. */
export const dropChange = (id: string): void => setQueue(withoutEntry(queueNow(), id));
export const allowChange = (id: string): void => setQueue(allowed(queueNow(), id, newId));

/** After the same was done with the PC there: what waits about it is older. */
export function supersede(is: (change: QueuedChange) => boolean): void {
  const left = queueNow().filter((entry) => !is(entry.change));
  if (left.length < queueNow().length) setQueue(left);
}

let sending: Promise<boolean> | null = null;

/**
 * Tells the PC, which just answered, of every change that waits, in order, but those `mayGo` holds back for now. `onDone` hears of each the PC did before it
 * stops waiting, so nothing that was hidden blinks. True when the PC did any. What wasn't answered stays, and is asked by
 * the same id, so the PC does nothing twice.
 */
export function sendQueue(session: Session, isCurrent: () => boolean, mayGo: (change: QueuedChange) => boolean, onDone: (entry: QueueEntry, outcome: QueuedOutcome) => void): Promise<boolean> {
  sending ??= (async () => {
    let did = false;
    const tried = new Set<string>();
    for (let entry = nextToSend(queueNow(), tried); entry; entry = nextToSend(queueNow(), tried)) {
      tried.add(entry.id);
      if (!mayGo(entry.change)) continue;
      const { id, change } = entry;
      let outcome: QueuedOutcome;
      try {
        const answer = await sendChange(session, id, change);
        if (tooOld !== (answer === null)) {
          tooOld = answer === null;
          tell();
        }
        if (answer === null) return did;
        outcome = answer;
      } catch (error) {
        // Gone again, or signed out: all of them wait. Anything else may go better the next time.
        if (error instanceof ApiError && error.kind !== "refused") return did;
        continue;
      }
      if (!isCurrent()) return did;
      if (outcome.state === "done" || (outcome.state === "ask" && outcome.deleted?.length)) {
        did = true;
        onDone(entry, outcome);
      }
      if (outcome.state === "done" && change.action === "account.rename") renamed.set(change.account, outcome.folder ?? change.to);
      setQueue(settled(queueNow(), id, outcome));
    }
    return did;
  })().finally(() => {
    sending = null;
  });
  return sending;
}

/** For unpairing; the file goes with the rest of the pairing's. */
export function forgetQueue(): void {
  queue = NO_QUEUE;
  tooOld = false;
  tell();
}

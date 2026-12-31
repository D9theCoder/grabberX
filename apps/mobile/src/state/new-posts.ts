/** What is new, kept on this phone and told to the PC. See `core/new-posts.ts`. */
import { useSyncExternalStore } from "react";
import { act, ACT_BODY_BYTES, ApiError, fetchNewPosts } from "../core/api";
import type { Session } from "../core/api";
import { newKeys, NOTHING_NEW, renamedNewPosts, seenBatches, seenHere, unseenAgain, withAllSeen, withAnswer, withDownloads, withTold } from "../core/new-posts";
import type { NewAccount, NewPosts } from "../core/new-posts";
import { loadNewPosts, saveNewPosts } from "./storage";

/** Posts seen one after another go to the PC together. */
const TELL_AFTER_MS = 2000;

let state: NewPosts | null = null;
let keys: ReturnType<typeof newKeys> = null;
/** The posts this phone downloaded and still has to send. Null until its files are read. */
let unsent: readonly NewAccount[] | null = null;
/** Who to tell. Null while the PC is away or doesn't let this phone. */
let pc: Session | null = null;
let job: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
/** Goes up when everything is forgotten, so an answer on its way is not put into the next pairing's list. */
let generation = 0;
const listeners = new Set<() => void>();

const now = (): NewPosts => (state ??= loadNewPosts());

function change(next: NewPosts) {
  if (next === state) return;
  state = next;
  keys = newKeys(next);
  saveNewPosts(next);
  for (const listener of listeners) listener();
}

export function newKeysNow() {
  if (!state) keys = newKeys(now());
  return keys;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The new posts of each album that has any. Null while the PC never said. */
export const useNewKeys = () => useSyncExternalStore(subscribe, newKeysNow);

/** Tells the PC of what waits. Whatever it doesn't take waits for the next time. */
async function tell(session: Session): Promise<void> {
  const started = generation;
  for (const { action, posts } of seenBatches(now().waiting, ACT_BODY_BYTES)) {
    try {
      await act(session, action);
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "refused") return;
      continue;
    }
    if (generation !== started) return;
    change(withTold(now(), posts));
  }
}

/** One after another: an answer from before the PC was told would call new what was just seen. */
function queue(work: () => Promise<void>): Promise<void> {
  const next = (job ?? Promise.resolve()).then(work).catch(() => {});
  job = next;
  return next;
}

/** After the PC answered: tells it what was seen here, and reads what is new. */
export function syncNewPosts(session: Session, mayTell: boolean): Promise<void> {
  pc = mayTell ? session : null;
  return queue(async () => {
    const started = generation;
    if (mayTell) await tell(session);
    const known = await fetchNewPosts(session);
    if (known && generation === started) change(withAnswer(now(), known, unsent ?? now().mine, Date.now()));
  });
}

/** What this phone downloaded itself, whenever that changes: what waits for the PC, and what it has by now. */
export function downloadedHere(waits: readonly NewAccount[], onPc: readonly NewAccount[]): void {
  unsent = waits;
  change(withDownloads(now(), waits, onPc));
}

/** The PC can't be reached: what is seen waits here. */
export function newPostsAway(): void {
  pc = null;
}

export function seePosts(posts: readonly { account: string; keys: Iterable<string> }[]): void {
  const next = seenHere(now(), posts, Date.now());
  if (next === now()) return;
  change(next);
  timer ??= setTimeout(() => {
    timer = undefined;
    const session = pc;
    if (session) void queue(() => tell(session));
  }, TELL_AFTER_MS);
}

/** An album was opened, which shows everything in it. */
export function seeAlbum(folder: string): void {
  const own = newKeysNow()?.get(folder);
  if (own) seePosts([{ account: folder, keys: own }]);
}

/**
 * Everything new is seen. The answer takes it back: on the PC too when it was told, which it is at once and not in
 * thousands of posts.
 */
export async function seeEverything(): Promise<() => Promise<void>> {
  const session = pc;
  if (session) {
    try {
      await queue(() => tell(session));
      const before = now();
      const { at } = await act(session, { action: "posts.allSeen" });
      change(withAllSeen(now(), Date.now()));
      return async () => {
        if (at !== undefined) await act(session, { action: "posts.undoAllSeen", at });
        change(before);
        await syncNewPosts(session, true);
      };
    } catch (error) {
      if (!(error instanceof ApiError) || error.kind === "unauthorized") throw error;
    }
  }
  const had = new Set(now().waiting);
  seePosts([...(newKeysNow() ?? [])].map(([account, own]) => ({ account, keys: own })));
  const added = now().waiting.filter((post) => !had.has(post));
  return async () => change(unseenAgain(now(), added));
}

export function newPostsRenamed(from: string, to: string): void {
  change(renamedNewPosts(now(), from, to));
}

/** For unpairing: the files on the phone go with the rest of the pairing's. */
export function forgetNewPosts(): void {
  generation += 1;
  pc = null;
  clearTimeout(timer);
  timer = undefined;
  state = NOTHING_NEW;
  unsent = null;
  keys = null;
  for (const listener of listeners) listener();
}

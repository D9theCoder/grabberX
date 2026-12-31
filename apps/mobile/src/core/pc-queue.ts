/**
 * Changes made on this phone while the PC is away (ADR-60). They are kept apart from what the PC said and laid over it, so
 * the phone shows them at once and nothing the PC sends can undo one before it was told. Pure.
 */
import { queuedChangeSchema, QUEUED_FILES, sameValue } from "@grabberx/shared/lib/queued-changes";
import type { QueuedChange, QueuedOutcome } from "@grabberx/shared/lib/queued-changes";
import { siteDef } from "@grabberx/shared/lib/sites";
import type { AccountState, PcSettings } from "./api";
import { withoutFiles } from "./listing";
import type { Listing } from "./listing";
import { counted } from "./look";
import { applyChange } from "./settings";
import type { SettingsChange } from "./settings";

export interface QueueEntry {
  id: string;
  at: number;
  change: QueuedChange;
  /** `ask`: the PC changed it too and waits for a yes to `now`. `no`: the PC can't do it. */
  state: "waiting" | "ask" | "no";
  why?: string;
  now?: QueuedChange;
  /** Of a delete: this phone's own copies, by path, which go once the PC's have. */
  own?: readonly string[];
}
/** In the order they were made, which is the order they go in. */
export type PcQueue = readonly QueueEntry[];
export const NO_QUEUE: PcQueue = [];

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const accountOf = (change: QueuedChange): string | null => ("account" in change ? change.account : null);
/** What only the last of may wait: a second one takes the first one's place. */
const isAbout = (entry: QueueEntry, change: QueuedChange) =>
  entry.change.action === change.action && change.action !== "files.delete" && (accountOf(change) === null || same(accountOf(entry.change)!, accountOf(change)!));

/** The queue with one more change. `newId` names each entry, once: the PC does a change by one id only once. */
export function withChange(queue: PcQueue, change: QueuedChange, at: number, newId: () => string, own?: readonly string[]): PcQueue {
  const before = queue.find((entry) => isAbout(entry, change));
  let rest = queue.filter((entry) => entry !== before);
  let next = change;
  // The PC compares with what it had before the first of them.
  if (before && (next.action === "settings.save" || next.action === "drive.save")) {
    const first = before.change as typeof next;
    next = { ...next, patch: { ...first.patch, ...next.patch }, saw: { ...next.saw, ...first.saw } } as QueuedChange;
  } else if (before && next.action === "account.set") {
    next = { ...next, saw: (before.change as typeof next).saw };
  } else if (next.action === "account.rename" && next.to === next.account) {
    return rest;
  } else if (next.action === "account.delete") {
    // Everything else about it goes with it.
    const { account } = next;
    rest = rest.filter((entry) => accountOf(entry.change) === null || !same(accountOf(entry.change)!, account));
  } else if (next.action === "files.delete") {
    const { account, files } = next;
    const known = new Set(rest.flatMap(({ change: other }) => (other.action === "files.delete" && same(other.account, account) ? other.files.map(({ path }) => path) : [])));
    const left = files.filter(({ path }) => !known.has(path));
    const parts = Array.from({ length: Math.ceil(left.length / QUEUED_FILES) }, (_, part) => left.slice(part * QUEUED_FILES, (part + 1) * QUEUED_FILES));
    return [...rest, ...parts.map((some): QueueEntry => ({ id: newId(), at, change: { action: "files.delete", account, files: some }, state: "waiting", ...(own ? { own } : {}) }))];
  }
  return [...rest, { id: newId(), at, change: next, state: "waiting", ...(own ? { own } : {}) }];
}

export const withoutEntry = (queue: PcQueue, id: string): PcQueue => queue.filter((entry) => entry.id !== id);

/** Yes to what the PC asked about, or another try of what it couldn't do. It goes by a new id, as it is another change. */
export const allowed = (queue: PcQueue, id: string, newId: () => string): PcQueue =>
  queue.map((entry): QueueEntry => (entry.id === id && entry.state !== "waiting" ? { id: newId(), at: entry.at, change: entry.now ?? entry.change, state: "waiting", ...(entry.own ? { own: entry.own } : {}) } : entry));

/** A folder that has another name by now takes what still waits about it along. */
export const queueRenamed = (queue: PcQueue, from: string, to: string): PcQueue =>
  queue.map((entry) => {
    const { change } = entry;
    if (!("account" in change) || !same(change.account, from) || change.action === "account.rename") return entry;
    return { ...entry, change: { ...change, account: to }, ...(entry.now && "account" in entry.now ? { now: { ...entry.now, account: to } } : {}) };
  });

/** What the PC made of one. */
export function settled(queue: PcQueue, id: string, outcome: QueuedOutcome): PcQueue {
  if (outcome.state === "later") return queue;
  if (outcome.state === "done") {
    const entry = queue.find((item) => item.id === id);
    const rest = withoutEntry(queue, id);
    return entry?.change.action === "account.rename" ? queueRenamed(rest, entry.change.account, outcome.folder ?? entry.change.to) : rest;
  }
  return queue.map((entry): QueueEntry => (entry.id === id ? { ...entry, state: outcome.state, why: outcome.why, ...(outcome.state === "ask" ? { now: outcome.now } : {}) } : entry));
}

/** The next one to send after `tried`. One about an account waits for the ones before it about that account. */
export function nextToSend(queue: PcQueue, tried: ReadonlySet<string>): QueueEntry | null {
  const held = new Set<string>();
  for (const entry of queue) {
    const account = accountOf(entry.change)?.toLowerCase() ?? entry.change.action;
    if (entry.state === "waiting" && !tried.has(entry.id) && !held.has(account)) return entry;
    held.add(account);
  }
  return null;
}

// What the phone shows

const waiting = (queue: PcQueue) => queue.filter((entry) => entry.state === "waiting").map((entry) => entry.change);

/** Without what was deleted here. What the PC asks about is still there, so it shows again. */
export function withQueue<T extends Listing | null>(listing: T, queue: PcQueue): T | Listing {
  if (!listing || queue.length === 0) return listing;
  const folders = new Set<string>();
  const files = new Set<string>();
  for (const change of waiting(queue)) {
    if (change.action === "account.delete") folders.add(change.account.toLowerCase());
    if (change.action === "files.delete") for (const { path } of change.files) files.add(`${change.account}/${path}`);
  }
  if (folders.size === 0) return files.size === 0 ? listing : withoutFiles(listing, files);
  const left = files.size === 0 ? listing : withoutFiles(listing, files);
  return {
    ...left,
    accounts: left.accounts.filter(({ folder }) => !folders.has(folder.toLowerCase())),
    files: left.files.filter(({ account }) => !folders.has(account.toLowerCase())),
  };
}

export const pausedNow = (queue: PcQueue, folder: string, paused: boolean): boolean =>
  waiting(queue).reduce((now, change) => (change.action === "account.pause" && same(change.account, folder) ? change.paused : now), paused);

export const linkedNow = (queue: PcQueue, folder: string) => {
  const change = waiting(queue).find((item) => item.action === "account.set" && same(item.account, folder));
  return change?.action === "account.set" ? change.linked : null;
};

/** The name a folder gets, or the one it has. Everything kept of it goes by its own name until the PC has renamed it. */
export function nameShown(queue: PcQueue, folder: string): string {
  const change = waiting(queue).find((item) => item.action === "account.rename" && same(item.account, folder));
  return change?.action === "account.rename" ? change.to : folder;
}

/** What the PC said of an account, with what waits to be told. */
export function withQueuedState<T extends Pick<AccountState, "folder" | "paused">>(state: T, queue: PcQueue): T {
  if (queue.length === 0) return state;
  const paused = pausedNow(queue, state.folder, state.paused);
  const isSet = "needsAccount" in state && linkedNow(queue, state.folder) !== null;
  return paused === state.paused && !isSet ? state : { ...state, paused, ...(isSet ? { needsAccount: false } : {}) };
}

export function withQueuedSettings(settings: PcSettings, queue: PcQueue): PcSettings {
  return waiting(queue).reduce((now, change) => {
    if (change.action === "settings.save") return applyChange(now, { settings: change.patch } as SettingsChange);
    return change.action === "drive.save" ? applyChange(now, { drive: change.patch }) : now;
  }, settings);
}

/** A change of settings with what stood there, or null where nothing changes. */
export function settingsChange(shown: PcSettings, change: SettingsChange): QueuedChange | null {
  if ("driveAction" in change) return null;
  const isDrive = "drive" in change;
  const patch = (isDrive ? change.drive : change.settings) as Record<string, unknown>;
  const { drive, settings } = shown;
  const stood = (isDrive ? { ...drive, accounts: drive?.accounts.filter((row) => row.selected).map((row) => row.folder) } : settings) as Record<string, unknown>;
  const keys = Object.keys(patch).filter((key) => !sameValue(patch[key], stood[key]));
  if (keys.length === 0) return null;
  const saw = Object.fromEntries(keys.map((key) => [key, stood[key] ?? null]));
  const changed = Object.fromEntries(keys.map((key) => [key, patch[key]]));
  return { action: isDrive ? "drive.save" : "settings.save", patch: changed, saw } as QueuedChange;
}

const SETTING_NAMES: Record<string, string> = {
  cookies: "sign-in on the PC",
  defaultMedia: "default media",
  historyRetention: "history retention",
  concurrency: "runs at the same time",
  schedule: "automatic updates",
  removeEmptyAccounts: "remove empty accounts",
  storyUpdates: "stories in updates",
  saveCaptions: "save captions",
  enabled: "sync with Google Drive",
  accounts: "accounts on Google Drive",
  cacheLimitMB: "Drive cache limit",
  uploadConcurrency: "uploads at the same time",
  paused: "pause Drive sync",
};

/** One line on what a change does. */
export function describeChange(change: QueuedChange): string {
  switch (change.action) {
    case "account.pause":
      return `${change.paused ? "Pause" : "Resume"} automatic updates of ${change.account}`;
    case "account.set":
      return `Set the account of ${change.account} to ${change.linked.account} (${siteDef(change.linked.site).label})`;
    case "settings.save":
    case "drive.save":
      return `Change settings: ${Object.keys(change.patch).map((key) => SETTING_NAMES[key] ?? key).join(", ")}`;
    case "account.rename":
      return `Rename ${change.account} to ${change.to}`;
    case "account.split":
      return `Split ${change.account} into one folder for each site`;
    case "files.delete":
      return `Move ${counted(change.files.length, "file")} of ${change.account} to the Recycle Bin`;
    case "account.delete":
      return `Move the folder ${change.account} to the Recycle Bin`;
  }
}

/** What a yes to the PC's question does, on its button. */
export const YES_WORDS: Record<QueuedChange["action"], string> = {
  "account.pause": "Change it",
  "account.set": "Use mine",
  "settings.save": "Use mine",
  "drive.save": "Use mine",
  "account.rename": "Rename",
  "account.split": "Split",
  "files.delete": "Delete anyway",
  "account.delete": "Delete anyway",
};

/** Read from the phone's own file. One entry that can't be read is left out, never the ones beside it. */
export function parseQueue(text: string | null): PcQueue {
  const value: unknown = JSON.parse(text ?? "[]");
  if (!Array.isArray(value)) return NO_QUEUE;
  return value.flatMap((item: Partial<QueueEntry> | null): QueueEntry[] => {
    const change = queuedChangeSchema.safeParse(item?.change).data;
    const now = queuedChangeSchema.safeParse(item?.now).data;
    if (!change || typeof item?.id !== "string") return [];
    const state = item.state === "no" || (item.state === "ask" && now) ? item.state : "waiting";
    return [{ id: item.id, at: typeof item.at === "number" ? item.at : 0, change, state, ...(typeof item.why === "string" ? { why: item.why } : {}), ...(now ? { now } : {}), ...(Array.isArray(item.own) ? { own: item.own.filter((path) => typeof path === "string") } : {}) }];
  });
}

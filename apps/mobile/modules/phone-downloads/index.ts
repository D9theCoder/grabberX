import { requireOptionalNativeModule } from "expo";
import type { JobSpec, Step } from "@grabberx/shared/lib/spec";
import type { PhoneAccount } from "@grabberx/shared/lib/phone-downloads";
import type { CheckOutcome } from "@grabberx/shared/lib/update-check";
import type { Walk } from "@grabberx/shared/lib/phone-walk";

export type PhoneJobStatus = "queued" | "running" | "stopping" | "done" | "failed" | "stopped";

/** A download the phone does or did by itself. */
export interface PhoneJob {
  id: string;
  folder: string;
  site: string;
  spec: JobSpec;
  status: PhoneJobStatus;
  step: number;
  steps: number;
  saved: number;
  skipped: number;
  failed: number;
  /** Times are Unix milliseconds; 0 is not yet. */
  createdAt: number;
  startedAt: number;
  endedAt: number;
  /** "diskFull", or gallery-dl's error lines. */
  reason: string | null;
  /** Whether the PC has the run and all its files. */
  synced: boolean;
}

export interface PhoneState {
  jobs: PhoneJob[];
  /** Why the download that is next has to wait. */
  hold: string | null;
  sync: {
    running: boolean;
    /** "unreachable", "unpaired", "old", "forbidden", "full", "failed", or the PC's own words. */
    problem: string | null;
    at: number;
    waiting: number;
    waitingBytes: number;
  };
  /** gallery-dl's version; null before the first download. */
  engine: string | null;
  signedIn: string[];
  /** Whether the phone's gallery shows the files, and whether this phone can do that. */
  open: boolean;
  canOpen: boolean;
  files: number;
  bytes: number;
  syncedBytes: number;
  /** Where gallery-dl writes. */
  root: string;
  archives: string;
  parts: string;
  /** Where a download notes down what its posts say. Absent in an app built before that. */
  captions?: string;
}

/** A file this phone downloaded itself. */
export interface PhoneFile {
  folder: string;
  path: string;
  /** Which site it is from, as `siteKey` names it. */
  site: string;
  size: number;
  mtime: number;
  uri: string;
  /** 0 not yet on the PC, 1 on the PC, 2 the PC can't take it. */
  sent: 0 | 1 | 2;
  width?: number;
  height?: number;
  /** Videos only. */
  seconds?: number;
  /** A small picture of it; absent when the phone couldn't read the file. */
  thumb?: string;
}

export interface NewPhoneJob {
  id: string;
  folder: string;
  site: string;
  spec: JobSpec;
  steps: Step["argv"][];
  simulate: boolean;
  /** What to keep of how far it gets down the account's list, and under what name. */
  walk?: Walk;
  walkKey?: string;
}

/** What gallery-dl said when it was asked what an update of an account would download (`AccountCheck.kt`). */
export interface PhoneCheckFacts {
  found?: number;
  /** It stopped counting there. */
  full?: boolean;
  limited?: boolean;
  timedOut?: boolean;
  failed?: boolean;
  errors?: string[];
  /** Why the phone couldn't ask at all. */
  problem?: string;
}

/** One account of a check, with what was known without asking or what the answer was. */
export interface PhoneCheckRow {
  folder: string;
  /** The account's `stamp` at the time; empty for one only this phone has. */
  stamp: string;
  outcome?: CheckOutcome;
  facts?: PhoneCheckFacts;
}

/** The phone's own Check for updates. Times are Unix milliseconds. */
export interface PhoneCheck {
  status: "checking" | "done";
  startedAt: number;
  at?: number;
  cancelled?: boolean;
  total: number;
  checked: number;
  current?: string;
  waiting?: { site: string; until: number };
  /** What else keeps it from going on. */
  hold?: string;
  rows: PhoneCheckRow[];
}

export interface PhoneCheckPlan {
  items: { folder: string; site: string; stamp: string; spec: JobSpec; steps: Step["argv"][]; stories: boolean[] }[];
  rows: PhoneCheckRow[];
  /** How many of the rows are answers of this check already. */
  checked: number;
}

type What = "jobs" | "files" | "accounts" | "sync" | "check";

interface Native {
  state(): Promise<string>;
  files(): Promise<string>;
  accounts(): Promise<string>;
  /** How far the folder's downloads got, newest first; and all its archive holds, one entry a line. */
  walks(folder: string): Promise<string>;
  archive(folder: string): Promise<string>;
  log(id: string): Promise<string>;
  enqueue(jobs: string): Promise<boolean>;
  stop(id: string): Promise<void>;
  forget(id: string): Promise<boolean>;
  resume(pcThere: boolean): Promise<boolean>;
  /** Absent in an app built before the phone could check by itself. */
  check?(): Promise<string>;
  startCheck?(plan: string): Promise<boolean>;
  stopCheck?(): Promise<void>;
  /** Absent in an app built before it. */
  planAway?(dueAt: number, unmetered: boolean): Promise<void>;
  dropMissing(): Promise<void>;
  updateEngine(): Promise<string>;
  /** Absent in a build from before them. */
  engineBytes?(): Promise<number>;
  removeEngine?(): Promise<boolean>;
  signIn(site: string): Promise<boolean>;
  /** Absent in an app built before it. */
  readPage?(url: string, id: string): Promise<boolean>;
  /** Absent in an app built before it. */
  ask?(argv: string[]): Promise<string | null>;
  signOut(site: string): Promise<void>;
  deleteFiles(files: [string, string][]): Promise<number>;
  /** Absent in an app built before folders could be split from the phone. */
  moveToFolder?(from: string, to: string, paths: string[]): Promise<number>;
  freeSynced(): Promise<number>;
  setOpen(open: boolean): Promise<void>;
  addListener(event: "onChange", listener: (change: { what: What[] }) => void): { remove(): void };
}

// Absent anywhere but in the Android build, and in an app built before this module.
const native = requireOptionalNativeModule<Native>("GrabberxDownloads");

/** Whether this app can download by itself. */
export const phoneDownloadsAvailable = native !== null;

function need(): Native {
  if (!native) throw new Error("This phone can't download by itself.");
  return native;
}

export const readPhoneState = async () => JSON.parse(await need().state()) as PhoneState;
export const readPhoneFiles = async () => JSON.parse(await need().files()) as PhoneFile[];
export const readPhoneAccounts = async () => JSON.parse(await need().accounts()) as PhoneAccount[];
export const readPhoneWalks = async (folder: string) => JSON.parse(await need().walks(folder)) as Walk[];
export const readPhoneArchive = async (folder: string) => (await need().archive(folder)).split("\n").filter(Boolean);
export const readPhoneLog = (id: string) => need().log(id);
/** False when Android didn't let them start now; they then start the next time the app opens. */
export const enqueuePhoneJobs = (jobs: NewPhoneJob[]) => need().enqueue(JSON.stringify(jobs));
/** Whether this app can look for new posts by itself. */
export const phoneChecksAvailable = native?.startCheck !== undefined;
export const readPhoneCheck = async () => JSON.parse((await native?.check?.()) ?? "null") as PhoneCheck | null;
/** False when Android didn't let it start. */
export const startPhoneCheck = async (plan: PhoneCheckPlan) => (await need().startCheck?.(JSON.stringify(plan))) ?? false;
export const stopPhoneCheck = async () => void (await need().stopCheck?.());
/** Whether this app can keep the PC's schedule by itself. */
export const awayWorkAvailable = native?.planAway !== undefined;
/** Has Android start the app's part of it at about `dueAt` with the app closed, or never with null. */
export const planAwayWork = async (dueAt: number | null, unmetered: boolean) => void (await native?.planAway?.(dueAt ?? 0, unmetered));
export const stopPhoneJob = (id: string) => need().stop(id);
export const forgetPhoneJob = (id: string) => need().forget(id);
/** Goes on with what was cut off, and syncs with the PC when it is there. */
export const resumePhoneWork = (pcThere: boolean) => need().resume(pcThere);
export const dropMissingPhoneFiles = () => need().dropMissing();
export const updatePhoneEngine = () => need().updateEngine();
/** What gallery-dl takes on this phone; null in a build that can't say or remove it. */
export const phoneEngineBytes = async () => (await native?.engineBytes?.()) ?? null;
/** False while a download uses it. */
export const removePhoneEngine = async () => (await native?.removeEngine?.()) ?? false;
/** Opens the site's own sign-in page. True once the phone has a session. */
export const signInOnPhone = (site: string) => need().signIn(site);
/** Whether this app can show a site's page to the person and read it there. */
export const canReadPageOnPhone = native?.readPage !== undefined;
/** Opens the page for the person, and keeps what it holds for the job `id`. False when they closed it. */
export const readPageOnPhone = async (url: string, id: string) => (await native?.readPage?.(url, id)) ?? false;
/** What gallery-dl prints for a short question; null when it can't say, and while a download runs. */
export const askPhoneEngine = async (argv: string[]) => (await native?.ask?.(argv)) ?? null;
export const signOutOnPhone = (site: string) => need().signOut(site);
export const deletePhoneFiles = (files: [string, string][]) => need().deleteFiles(files);
/**
 * Files the PC moved to another of its folders: this phone's own copies of them follow. Answers how many did, or -1 when
 * a download or a sync is using them now.
 */
export const movePhoneFiles = async (from: string, to: string, paths: string[]) => (await native?.moveToFolder?.(from, to, paths)) ?? 0;
export const freeSyncedPhoneFiles = () => need().freeSynced();
export const setPhoneFilesOpen = (open: boolean) => need().setOpen(open);

export function onPhoneChange(listener: (what: What[]) => void): () => void {
  const subscription = native?.addListener("onChange", ({ what }) => listener(what));
  return () => subscription?.remove();
}

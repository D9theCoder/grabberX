/** The phone's own downloads: what runs, what it has, and asking for more (ADR-36). */
import { useSyncExternalStore } from "react";
import { PermissionsAndroid, Platform } from "react-native";
import { siteKey } from "@grabberx/shared/lib/request-site";
import { PHONE_SIGN_IN, phoneSteps, phoneUpdateSpec } from "@grabberx/shared/lib/phone-downloads";
import type { PhoneAccount } from "@grabberx/shared/lib/phone-downloads";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import { offlineRelPath } from "@grabberx/shared/lib/offline";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import type { JobSpec, SiteId } from "@grabberx/shared/lib/spec";
import { applyUpdateLimit } from "@grabberx/shared/lib/update-limits";
import type { UpdateLimit } from "@grabberx/shared/lib/update-limits";
import { accountOnPc, inKnownFolder } from "../core/phone-folder";
import {
  dropMissingPhoneFiles,
  enqueuePhoneJobs,
  movePhoneFiles,
  onPhoneChange,
  phoneDownloadsAvailable,
  readPhoneAccounts,
  readPhoneFiles,
  readPhoneState,
  resumePhoneWork,
  signInOnPhone,
} from "../../modules/phone-downloads";
import type { NewPhoneJob, PhoneFile, PhoneState } from "../../modules/phone-downloads";

interface Phone {
  /** Null until it has been read, and in an app that can't download by itself. */
  state: PhoneState | null;
  files: readonly PhoneFile[];
  /** The PC's accounts, as it last told them. */
  accounts: readonly PhoneAccount[];
}

let phone: Phone = { state: null, files: [], accounts: [] };
const listeners = new Set<() => void>();
let filesStarted: Promise<void> | null = null;
let restStarted: Promise<void> | null = null;
let listening = false;

function set(change: Partial<Phone>) {
  phone = { ...phone, ...change };
  for (const listener of listeners) listener();
}

async function read(what: readonly string[]) {
  try {
    const [state, files, accounts] = await Promise.all([
      readPhoneState(),
      what.includes("files") ? readPhoneFiles() : phone.files,
      what.includes("accounts") ? readPhoneAccounts() : phone.accounts,
    ]);
    set({ state, files, accounts });
  } catch (error) {
    console.warn("Couldn't read the phone's downloads.", error);
  }
}

function listen() {
  if (listening) return;
  listening = true;
  onPhoneChange((what) => void read(what));
}

/**
 * Fast startup read: only the phone's downloaded files (needed to merge into the Library without a layout shift).
 * Skips reading 100 jobs, decrypting site sessions from AndroidKeyStore, reading accounts, and scanning the gallery.
 */
export function startPhoneFiles(): Promise<void> {
  if (!phoneDownloadsAvailable) return Promise.resolve();
  filesStarted ??= (async () => {
    listen();
    try {
      const files = await readPhoneFiles();
      if (files.length > 0 || phone.files.length > 0) set({ files });
    } catch (error) {
      console.warn("Couldn't read the phone's downloaded files.", error);
    }
  })();
  return filesStarted;
}

/** Finishes reading the phone's download state, accounts and pruning deleted gallery copies off the startup critical path. */
export function startPhoneRest(): Promise<void> {
  if (!phoneDownloadsAvailable) return Promise.resolve();
  restStarted ??= (async () => {
    listen();
    try {
      const [state, accounts] = await Promise.all([readPhoneState(), readPhoneAccounts()]);
      set({ state, accounts });
      // The phone's gallery can delete what it was shown; run in the background so startup never waits for external storage.
      if (state.open) void dropMissingPhoneFiles().catch(() => {});
    } catch (error) {
      console.warn("Couldn't read the phone's downloads.", error);
    }
  })();
  return restStarted;
}

/** Reads what the phone has, once, and follows it from then on. */
export function startPhone(): Promise<void> {
  if (!phoneDownloadsAvailable) return Promise.resolve();
  return Promise.all([startPhoneFiles(), startPhoneRest()]).then(() => {});
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const usePhone = (): Phone => useSyncExternalStore(subscribe, () => phone);
export const phoneNow = (): Phone => phone;

/** Goes on with what Android or the person cut off, and syncs when the PC is there. */
export function wakePhone(pcThere: boolean): void {
  if (phoneDownloadsAvailable) void resumePhoneWork(pcThere).catch((error) => console.warn("Couldn't go on with the phone's downloads.", error));
}

const onPc = (folder: string) => accountOnPc(phone.accounts, folder);

/** The site this phone has to sign in to before it can download this; null when there is nothing to do. */
export function missingSignIn(spec: Pick<JobSpec, "site" | "account">): { site: SiteId; label: string } | null {
  const site = siteKey(spec) as SiteId;
  const label = PHONE_SIGN_IN[site];
  return label && !phone.state?.signedIn.includes(site) ? { site, label } : null;
}

let asked = false;

/** Android 13 and later hide a download's notification until the person allows it. It runs either way. */
async function mayShowNotification() {
  if (asked || Platform.OS !== "android" || Number(Platform.Version) < 33) return;
  asked = true;
  await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(() => {});
}

const newId = () => `phone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const active = new Set(["queued", "running", "stopping"]);

/** Puts downloads in the phone's line. Opens the site's sign-in first where it needs one. Returns how many it took. */
export async function downloadOnPhone(specs: readonly JobSpec[]): Promise<number> {
  return (await queueOnPhone(specs)).length;
}

/** `downloadOnPhone`, answering the ids of the jobs it queued. */
async function queueOnPhone(specs: readonly JobSpec[]): Promise<string[]> {
  await startPhone();
  const dirs = phone.state;
  if (!dirs) throw new Error("This phone can't download by itself.");
  for (const spec of specs) {
    const missing = missingSignIn(spec);
    if (missing && !(await signInOnPhone(missing.site))) throw new Error(`Sign in to ${missing.label} on this phone to download from it.`);
    if (missing) await read([]);
  }
  await mayShowNotification();
  const busy = new Set((phone.state ?? dirs).jobs.filter((job) => active.has(job.status)).map((job) => job.folder.toLowerCase()));
  const jobs: NewPhoneJob[] = [];
  for (const asOf of specs) {
    const spec = inKnownFolder(asOf, { accounts: phone.accounts, files: phone.files, jobs: (phone.state ?? dirs).jobs });
    const folder = folderNameFor(spec);
    // One download of an account at a time, as on the PC.
    if (busy.has(folder.toLowerCase())) continue;
    busy.add(folder.toLowerCase());
    jobs.push({ id: newId(), folder, site: siteKey(spec), spec, steps: phoneSteps(spec, dirs), simulate: spec.simulate });
  }
  if (jobs.length > 0 && !(await enqueuePhoneJobs(jobs))) throw new Error("Android didn't let the download start. Keep grabberX open and try again.");
  await read([]);
  return jobs.map((job) => job.id);
}

/** How often, and how many times, a split waits for a sync or a download to let go of this phone's own files. */
const FOLLOW_MS = 3000;
const FOLLOW_TRIES = 10;

/** Files the PC moved out of `from`: this phone's own copies move too, or they would show there as only on this phone. */
export async function followSplit(from: string, moved: readonly Pick<OfflineIndexFile, "account" | "folder" | "filename">[]): Promise<void> {
  const own = new Set(phone.files.filter((file) => file.folder === from).map((file) => file.path));
  const byFolder = new Map<string, string[]>();
  for (const file of moved) {
    const path = offlineRelPath(file.folder, file.filename);
    if (own.has(path)) byFolder.set(file.account, [...(byFolder.get(file.account) ?? []), path]);
  }
  for (const [to, paths] of byFolder) {
    for (let tries = 0; tries < FOLLOW_TRIES; tries += 1) {
      if ((await movePhoneFiles(from, to, paths)) >= 0) break;
      await new Promise((resolve) => setTimeout(resolve, FOLLOW_MS));
    }
  }
}

/** Whether this phone has files of the account that the PC doesn't have yet. */
export const hasUnsent = (folder: string) => phone.files.some((file) => file.sent === 0 && file.folder.toLowerCase() === folder.toLowerCase());

/** How many accounts an update took on, whichever of the two does it. */
export interface UpdateAnswer {
  started?: number;
  skipped?: number;
}

/** Updates of these accounts on the phone, or of all it knows but the paused ones. `limit` narrows each one. */
export async function updateOnPhone(folders?: readonly string[], limit?: UpdateLimit): Promise<{ started: number; skipped: number; ids: string[] }> {
  await startPhone();
  const jobs = phone.state?.jobs ?? [];
  const all = new Set([...phone.accounts.filter((account) => !account.paused).map((account) => account.folder), ...phone.files.map((file) => file.folder)]);
  const wanted = folders ?? [...all];
  const specs = wanted.flatMap((folder) => {
    const runs = jobs.filter((job) => job.folder === folder);
    const spec = phoneUpdateSpec(onPc(folder)?.spec ?? null, runs);
    return spec && spec.site !== "pixiv" ? [limit ? applyUpdateLimit(spec, limit) : spec] : [];
  });
  if (specs.length === 0) {
    throw new Error(
      folders?.length === 1
        ? `This phone doesn't know how to update ${folders[0]} yet. It learns that from the PC the next time it is in reach.`
        : "This phone doesn't know your accounts yet. It learns them from the PC the next time it is in reach.",
    );
  }
  const ids = await queueOnPhone(specs);
  return { started: ids.length, skipped: wanted.length - ids.length, ids };
}

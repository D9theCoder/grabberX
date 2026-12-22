/** The phone's own downloads: what runs, what it has, and asking for more (ADR-36). */
import { useSyncExternalStore } from "react";
import { PermissionsAndroid, Platform } from "react-native";
import { siteKey } from "@grabberx/shared/lib/request-site";
import { PHONE_SIGN_IN, phoneSteps, phoneUpdateSpec } from "@grabberx/shared/lib/phone-downloads";
import type { PhoneAccount } from "@grabberx/shared/lib/phone-downloads";
import { isPostLinkRun } from "@grabberx/shared/lib/shared-link";
import { disambiguatedFolderName, siteOfSpec } from "@grabberx/shared/lib/site-split";
import { folderNameFor, siteDef } from "@grabberx/shared/lib/sites";
import type { JobSpec, SiteId } from "@grabberx/shared/lib/spec";
import { applyUpdateLimit } from "@grabberx/shared/lib/update-limits";
import type { UpdateLimit } from "@grabberx/shared/lib/update-limits";
import {
  dropMissingPhoneFiles,
  enqueuePhoneJobs,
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

/** The account as the PC names it: Windows takes "Alice" and "alice" for one folder, the phone doesn't. */
const onPc = (folder: string) => phone.accounts.find((account) => account.folder.toLowerCase() === folder.toLowerCase());

/** The same folder and the same layout the PC uses for this account, so one file has one place on both. */
function asOnPc(spec: JobSpec): JobSpec {
  const folder = folderNameFor(spec);
  const known = onPc(folder);
  if (!known) return spec;
  const knownSite = known.spec ? siteOfSpec(known.spec) : undefined;
  const targetSite = siteOfSpec(spec);
  if (!isPostLinkRun(spec) && knownSite && knownSite !== targetSite) {
    if (spec.folder?.trim()) {
      throw new Error(`"${known.folder}" already holds ${siteDef(knownSite).label} downloads. Choose a different folder name in Options → Folder name.`);
    }
    const taken = new Set<string>([known.folder]);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = disambiguatedFolderName(folder, targetSite, taken);
      const match = onPc(candidate);
      const matchSite = match?.spec ? siteOfSpec(match.spec) : undefined;
      if (!match || !matchSite || matchSite === targetSite) {
        return {
          ...spec,
          folder: match?.folder ?? candidate,
          ...(match?.spec ? { layout: match.spec.layout } : {}),
        };
      }
      taken.add(candidate);
    }
  }
  return { ...spec, ...(known.folder === folder ? {} : { folder: known.folder }), ...(known.spec ? { layout: known.spec.layout } : {}) };
}

/** The site this phone has to sign in to before it can download this; null when there is nothing to do. */
export function missingSignIn(spec: Pick<JobSpec, "site" | "account">): { site: SiteId; label: string } | null {
  const site = siteKey(spec) as SiteId;
  const label = PHONE_SIGN_IN[site];
  return label && !phone.state?.signedIn.includes(site) ? { site, label } : null;
}

let asked = false;

/** Android 13 and later hide a notification of what goes on until the person allows it. It goes on either way. */
export async function mayShowNotification(): Promise<void> {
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
    const spec = asOnPc(asOf);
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

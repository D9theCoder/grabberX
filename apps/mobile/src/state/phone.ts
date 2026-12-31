/** The phone's own downloads: what runs, what it has, and asking for more (ADR-36). */
import { useSyncExternalStore } from "react";
import { PermissionsAndroid, Platform } from "react-native";
import { captionStep } from "@grabberx/shared/lib/caption-step";
import { siteKey } from "@grabberx/shared/lib/request-site";
import { needsArchive, PHONE_SIGN_IN, phoneCheckSteps, phoneJob, phoneUpdateSpec, signInIsOptional } from "@grabberx/shared/lib/phone-downloads";
import type { PhoneAccount, PhoneKnown } from "@grabberx/shared/lib/phone-downloads";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import { offlineRelPath } from "@grabberx/shared/lib/offline";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { createDefaultSpec } from "@grabberx/shared/lib/spec";
import type { JobSpec, SiteId } from "@grabberx/shared/lib/spec";
import { modernSpec, newTikTokSpec } from "@grabberx/shared/lib/tiktok";
import { applyUpdateLimit } from "@grabberx/shared/lib/update-limits";
import type { UpdateLimit } from "@grabberx/shared/lib/update-limits";
import { limitOf, mediaChoiceOf, NOTHING_TAKEN, patchedTake, withoutLimit, withTake } from "@grabberx/shared/lib/update-take";
import type { AccountTake, TakePatch } from "@grabberx/shared/lib/update-take";
import { choiceOf, contentOf } from "@grabberx/shared/lib/stories";
import type { CheckResult } from "@grabberx/shared/lib/update-check";
import { clearableRuns, parseCleared, settleCleared } from "../core/cleared-runs";
import { AUTO_RUN } from "../core/away-schedule";
import type { Looked } from "../core/away-schedule";
import { accountsHere, whyNotChecked } from "../core/phone-check";
import { accountOnPc, inFolderOf, inKnownFolder } from "../core/phone-folder";
import { keptAnswer } from "./kept-answers";
import { linkedNow, pausedNow } from "../core/pc-queue";
import { onQueueChange, queueNow, supersede } from "./pc-queue";
import { openForPhone } from "./open-link";
import { readDocNow, writeDocNow } from "./storage";
import {
  dropMissingPhoneFiles,
  enqueuePhoneJobs,
  forgetPhoneJob,
  movePhoneFiles,
  onPhoneChange,
  phoneDownloadsAvailable,
  readPageOnPhone,
  readPhoneAccounts,
  readPhoneArchive,
  readPhoneCheck,
  readPhoneFiles,
  readPhoneState,
  readPhoneWalks,
  resumePhoneWork,
  signInOnPhone,
  startPhoneCheck,
  stopPhoneCheck,
} from "../../modules/phone-downloads";
import type { NewPhoneJob, PhoneCheck, PhoneCheckPlan, PhoneFile, PhoneState } from "../../modules/phone-downloads";

interface Phone {
  /** Null until it has been read, and in an app that can't download by itself. */
  state: PhoneState | null;
  files: readonly PhoneFile[];
  /** The PC's accounts, as it last told them. */
  accounts: readonly PhoneAccount[];
  /** Runs that were cleared from History before the PC had all their files. */
  cleared: readonly string[];
  /** Its own Check for updates: the one that goes on, or else the last. */
  check: PhoneCheck | null;
}

let phone: Phone = { state: null, files: [], accounts: [], cleared: [], check: null };
const listeners = new Set<() => void>();
let filesStarted: Promise<void> | null = null;
let restStarted: Promise<void> | null = null;
let listening = false;

function set(change: Partial<Phone>) {
  phone = { ...phone, ...change };
  for (const listener of listeners) listener();
}

// Both hold what was written before TikTok was a site of its own (ADR-46).
async function readState(): Promise<PhoneState> {
  const state = await readPhoneState();
  return { ...state, jobs: state.jobs.map((job) => ({ ...job, spec: modernSpec(job.spec) })) };
}
async function readAccounts(): Promise<PhoneAccount[]> {
  pcAccounts = (await readPhoneAccounts()).map((account) => (account.spec ? { ...account, spec: modernSpec(account.spec) } : account));
  return withWaiting(pcAccounts);
}

/** As the PC told them. What this phone goes by has the changes that still wait for the PC. */
let pcAccounts: readonly PhoneAccount[] = [];
function withWaiting(accounts: readonly PhoneAccount[]): PhoneAccount[] {
  const queue = queueNow();
  return accounts.map((account) => {
    const linked = linkedNow(queue, account.folder);
    const base = () => account.spec ?? createDefaultSpec(keptAnswer("settings")?.settings ?? { defaultMedia: "all", cookies: { browser: "none" } });
    return { ...account, paused: pausedNow(queue, account.folder, account.paused), spec: linked ? { ...base(), ...linked, folder: account.folder } : account.spec };
  });
}

/** Which account the PC said an album has; null when it doesn't know, or never told. */
export function keptAccountOf(folder: string): { site: SiteId; account: string } | null {
  const spec = accountOnPc(pcAccounts, folder)?.spec;
  return spec ? { site: spec.site, account: spec.account } : null;
}

async function read(what: readonly string[]) {
  try {
    const [state, files, accounts, check] = await Promise.all([
      readState(),
      what.includes("files") ? readPhoneFiles() : phone.files,
      what.includes("accounts") ? readAccounts() : phone.accounts,
      what.includes("check") ? readPhoneCheck() : phone.check,
    ]);
    set({ state, files, accounts, check });
    dropCleared();
  } catch (error) {
    console.warn("Couldn't read the phone's downloads.", error);
  }
}

function listen() {
  if (listening) return;
  listening = true;
  onQueueChange(() => set({ accounts: withWaiting(pcAccounts) }));
  onPhoneChange((what) => {
    void read(what);
    if (what.includes("sync") || what.includes("jobs")) moveFollowing();
  });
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
      const [state, accounts, check] = await Promise.all([readState(), readAccounts(), readPhoneCheck()]);
      set({ state, accounts, check, cleared: readDocNow(CLEARED, parseCleared) });
      dropCleared();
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
  return label && !signInIsOptional(site) && !phone.state?.signedIn.includes(site) ? { site, label } : null;
}

let asked = false;

/** Android 13 and later hide a notification of what goes on until the person allows it. It goes on either way. */
export async function mayShowNotification(): Promise<void> {
  if (asked || Platform.OS !== "android" || Number(Platform.Version) < 33) return;
  asked = true;
  await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(() => {});
}

const CLEARED = "cleared-runs.json";

function setCleared(cleared: readonly string[]): void {
  if (cleared.length === phone.cleared.length && cleared.every((id, at) => id === phone.cleared[at])) return;
  writeDocNow(CLEARED, JSON.stringify(cleared));
  set({ cleared });
}

/** Cleared runs the PC has in full by now are forgotten for good. */
function dropCleared(): void {
  if (!phone.state || phone.cleared.length === 0) return;
  const { forget, cleared } = settleCleared(phone.state.jobs, phone.cleared);
  setCleared(cleared);
  for (const id of forget) void forgetPhoneJob(id).catch((error) => console.warn("Couldn't forget a cleared run.", error));
}

/** Takes a run of the phone's own out of History; it has to be over. */
export function clearPhoneRun(id: string): void {
  setCleared([...new Set([...phone.cleared, id])]);
  dropCleared();
}

/** Takes every run of the phone's own that is over out of History, however it ended. */
export async function clearPhoneRuns(): Promise<void> {
  if (!phoneDownloadsAvailable) return;
  // The app sees the newest runs only: once they are gone, older ones may show.
  for (let rounds = 0; rounds < 20; rounds++) {
    const over = clearableRuns(phone.state?.jobs ?? [], phone.cleared).map(({ id }) => id);
    if (over.length === 0) return;
    setCleared([...phone.cleared, ...over]);
    const { forget } = settleCleared(phone.state!.jobs, phone.cleared);
    for (const id of forget) await forgetPhoneJob(id);
    await read([]);
  }
}

const newId = () => `phone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const active = new Set(["queued", "running", "stopping"]);

/** Puts downloads in the phone's line. Opens the site's sign-in first where it needs one. Returns how many it took. */
export async function downloadOnPhone(specs: readonly JobSpec[]): Promise<number> {
  return (await queueOnPhone(specs)).length;
}

/**
 * Opens a link's page for the person, who passes the check it may have, and then downloads what the page held. Null when
 * they closed it, and otherwise how many downloads that queued.
 */
export async function downloadFromPage(spec: JobSpec): Promise<number | null> {
  const id = newId();
  return (await readPageOnPhone(spec.account, id)) ? (await queueOnPhone([spec], { id })).length : null;
}

/** All that says how far this phone's copy of the account is complete. */
async function knownOf(spec: JobSpec, folder: string): Promise<PhoneKnown> {
  const account = onPc(folder);
  const runs = (phone.state?.jobs ?? []).filter((job) => job.folder === folder);
  const known = { plan: account?.spec ?? null, onPc: account !== undefined, runs, walks: await readPhoneWalks(folder) };
  return needsArchive(spec, known) ? { ...known, entries: await readPhoneArchive(folder) } : known;
}

/**
 * `downloadOnPhone`, answering the ids of the jobs it queued. `id` is for a single one, when it had to be known before.
 * `update`: they take what is new since the last ones. `unasked`: nobody is there to sign in or to allow anything.
 */
async function queueOnPhone(specs: readonly JobSpec[], { id, update = false, unasked = false }: { id?: string; update?: boolean; unasked?: boolean } = {}): Promise<string[]> {
  await startPhone();
  const dirs = phone.state;
  if (!dirs) throw new Error("This phone can't download by itself.");
  const opened: Awaited<ReturnType<typeof openForPhone>>[] = [];
  for (const asked of specs) {
    let next = await openForPhone(asked);
    const missing = missingSignIn(next.spec);
    if (missing && (unasked || !(await signInOnPhone(missing.site)))) throw new Error(`Sign in to ${missing.label} on this phone to download from it.`);
    if (missing) {
      await read([]);
      // Signed in, the site may say whose post it is.
      next = await openForPhone(next.spec);
    }
    opened.push(next);
  }
  if (!unasked) await mayShowNotification();
  const busy = new Set((phone.state ?? dirs).jobs.filter((job) => active.has(job.status)).map((job) => job.folder.toLowerCase()));
  const jobs: NewPhoneJob[] = [];
  for (const { spec: asOf, whose } of opened) {
    const folders = { accounts: phone.accounts, files: phone.files, jobs: (phone.state ?? dirs).jobs };
    const target = whose ? inFolderOf(asOf, whose, folders) : inKnownFolder(newTikTokSpec(asOf), folders);
    const folder = folderNameFor(target);
    // One download of an account at a time, as on the PC.
    if (busy.has(folder.toLowerCase())) continue;
    busy.add(folder.toLowerCase());
    const { spec, steps, walk, walkKey } = phoneJob(target, dirs, await knownOf(target, folder), update);
    const run = id ?? (unasked ? newId().replace(/^phone-/, AUTO_RUN) : newId());
    // Noted down for this phone and for the PC, whose own setting says whether captions are kept.
    const noting = !spec.simulate && dirs.captions !== undefined && keptAnswer("settings")?.settings.saveCaptions !== false;
    const noted = noting ? steps.map((argv) => captionStep({ label: "all", argv }, dirs.captions!, run).argv) : steps;
    jobs.push({ id: run, folder, site: siteKey(spec), spec, steps: noted, simulate: spec.simulate, ...(walk ? { walk, walkKey } : {}) });
  }
  // Downloaded again, a folder isn't to go any more.
  for (const { folder, simulate } of jobs) if (!simulate) supersede((change) => change.action === "account.delete" && change.account.toLowerCase() === folder.toLowerCase());
  if (jobs.length > 0 && !(await enqueuePhoneJobs(jobs))) throw new Error("Android didn't let the download start. Keep grabberX open and try again.");
  await read([]);
  return jobs.map((job) => job.id);
}

interface Move {
  from: string;
  to: string;
  paths: string[];
}
const MOVES = "phone-moves.json";
const parseMoves = (text: string | null): Move[] => {
  const value: unknown = JSON.parse(text ?? "[]");
  return Array.isArray(value) ? value.filter((move: Partial<Move> | null): move is Move => typeof move?.from === "string" && typeof move.to === "string" && Array.isArray(move.paths)) : [];
};
/** Moves of this phone's own files still to be done, as a sync or a download was using them. On the disk, as the PC renames a folder only once. */
let following: Move[] | null = null;
function setFollowing(moves: Move[]): void {
  if (moves.length > 0 || (following?.length ?? 0) > 0) writeDocNow(MOVES, JSON.stringify(moves));
  following = moves;
}
let moving: Promise<void> | null = null;

/** Tried at once, and again whenever a sync or a download says something changed. */
function moveFollowing(): void {
  following ??= readDocNow(MOVES, parseMoves);
  if (following.length === 0) return;
  moving ??= (async () => {
    const left: Move[] = [];
    const now = following ?? [];
    for (const move of now) {
      const done = await movePhoneFiles(move.from, move.to, move.paths).catch((error: unknown) => {
        console.warn("Couldn't move this phone's own files to their new album.", error);
        return 0;
      });
      if (done < 0) left.push(move);
    }
    // Any that came meanwhile are at the end.
    setFollowing([...left, ...(following ?? []).slice(now.length)]);
  })().finally(() => {
    moving = null;
  });
}

/**
 * Files the PC moved out of `from`: this phone's own copies move too, or they would show there as only on this phone.
 * Windows takes "Alice" and "alice" for one folder, and this phone may have saved into either.
 */
export function followSplit(from: string, moved: readonly Pick<OfflineIndexFile, "account" | "folder" | "filename">[]): void {
  const target = new Map(moved.map((file) => [offlineRelPath(file.folder, file.filename).toLowerCase(), file.account]));
  const moves = new Map<string, Move>();
  for (const { folder, path } of phone.files) {
    const to = folder.toLowerCase() === from.toLowerCase() ? target.get(path.toLowerCase()) : undefined;
    if (to === undefined) continue;
    const key = `${folder}/${to}`;
    const move = moves.get(key) ?? { from: folder, to, paths: [] };
    move.paths.push(path);
    moves.set(key, move);
  }
  setFollowing([...(following ?? readDocNow(MOVES, parseMoves)), ...moves.values()]);
  moveFollowing();
}

/** A folder has another name on the PC: this phone's own files in it go along, sent or not. */
export function followRename(from: string, to: string): void {
  const moves = new Map<string, Move>();
  for (const { folder, path } of phone.files) {
    if (folder.toLowerCase() !== from.toLowerCase() || folder === to) continue;
    const move = moves.get(folder) ?? { from: folder, to, paths: [] };
    move.paths.push(path);
    moves.set(folder, move);
  }
  setFollowing([...(following ?? readDocNow(MOVES, parseMoves)), ...moves.values()]);
  moveFollowing();
}

/** Whether this phone has files of the account that the PC doesn't have yet. */
export const hasUnsent = (folder: string) => phone.files.some((file) => file.sent === 0 && file.folder.toLowerCase() === folder.toLowerCase());

/** How many accounts an update took on, whichever of the two does it. */
export interface UpdateAnswer {
  started?: number;
  skipped?: number;
}

const updateSpecOf = (folder: string) => phoneUpdateSpec(onPc(folder)?.spec ?? null, (phone.state?.jobs ?? []).filter((job) => job.folder === folder));

/** What an update of these accounts on this phone gets, as `accountTakes` says it on the PC. */
export async function takesOnPhone(folders: readonly string[]): Promise<AccountTake[]> {
  await startPhone();
  return folders.flatMap((folder) => {
    const spec = updateSpecOf(folder);
    const limit = spec && limitOf(spec);
    return spec ? [{ folder, site: spec.site, content: contentOf(spec), media: spec.media, ...(limit ? { limit } : {}) }] : [];
  });
}

/** The update with what was asked of it. For this once, it says what the account gets otherwise. */
function askedOf(spec: JobSpec, { limit, take }: { limit?: UpdateLimit; take?: TakePatch }): JobSpec {
  let asked = spec;
  if (take) {
    const next = patchedTake(spec.site, { content: contentOf(spec), media: spec.media }, take);
    if (!next) throw new Error(NOTHING_TAKEN);
    asked = withTake(spec, next, take.once ? { content: choiceOf(spec), media: mediaChoiceOf(spec) } : next);
    if (take.limit === null) asked = withoutLimit(asked);
  }
  return limit ? applyUpdateLimit(asked, limit) : asked;
}

/** Updates of these accounts on the phone, or of all it knows but the paused ones, with what was `asked` of each. */
export async function updateOnPhone(folders?: readonly string[], asked: { limit?: UpdateLimit; take?: TakePatch } = {}): Promise<{ started: number; skipped: number; ids: string[] }> {
  await startPhone();
  const wanted = folders ?? accountsHere(phone.accounts, phone.files);
  const specs = wanted.flatMap((folder) => {
    const spec = updateSpecOf(folder);
    return spec && spec.site !== "pixiv" ? [askedOf(spec, asked)] : [];
  });
  if (specs.length === 0) {
    throw new Error(
      folders?.length === 1
        ? `This phone doesn't know how to update ${folders[0]} yet. It learns that from the PC the next time it is in reach.`
        : "This phone doesn't know your accounts yet. It learns them from the PC the next time it is in reach.",
    );
  }
  // Posts between dates asked for this once are read from the first to the last, whatever is here already.
  const ids = await queueOnPhone(specs, { update: !asked.limit || asked.limit.kind === "newest" });
  return { started: ids.length, skipped: wanted.length - ids.length, ids };
}

/**
 * Looks for new posts on this phone, downloading nothing. Asks about every account it knows but the paused ones, or, with the
 * results of the last check, only about those it couldn't check. The others' results stay.
 */
export async function checkOnPhone(last?: readonly CheckResult[]): Promise<void> {
  await startPhone();
  if (!phone.state) throw new Error("This phone can't check for new posts by itself.");
  const again = last?.filter(({ state }) => state === "unknown").map(({ folder }) => folder);
  const wanted = again ?? accountsHere(phone.accounts, phone.files);
  if (wanted.length === 0) throw new Error("This phone doesn't know your accounts yet. It learns them from the PC the next time it is in reach.");
  await mayShowNotification();
  const rows: PhoneCheckPlan["rows"] = [];
  for (const { folder, ...outcome } of last ?? []) rows.push({ folder, stamp: stampOf(folder), outcome });
  await beginCheck(wanted, rows);
}

const stampOf = (folder: string) => onPc(folder)?.stamp ?? "";

/** `rows`: what stands already. */
async function beginCheck(wanted: readonly string[], rows: PhoneCheckPlan["rows"]): Promise<void> {
  const dirs = phone.state!;
  const items: PhoneCheckPlan["items"] = [];
  let checked = 0;
  for (const folder of wanted) {
    const spec = updateSpecOf(folder);
    const outcome = whyNotChecked(spec, spec && missingSignIn(spec));
    if (outcome || !spec) {
      const at = rows.findIndex((row) => row.folder === folder);
      rows.splice(at < 0 ? rows.length : at, at < 0 ? 0 : 1, { folder, stamp: stampOf(folder), outcome: outcome! });
      checked += 1;
      continue;
    }
    const target = { ...spec, folder };
    items.push({ folder, site: siteKey(spec), stamp: stampOf(folder), spec: target, ...phoneCheckSteps(target, dirs, await knownOf(target, folder)) });
  }
  if (!(await startPhoneCheck({ items, rows, checked }))) throw new Error("Android didn't let the check start. Keep grabberX open and try again.");
  await read(["check"]);
}

/** The accounts this phone can ask about with nobody there, and when it last did. */
function askable(): Looked[] {
  return accountsHere(phone.accounts, phone.files).flatMap((folder) => {
    const spec = updateSpecOf(folder);
    if (whyNotChecked(spec, spec && missingSignIn(spec))) return [];
    const at = (phone.state?.jobs ?? []).filter((job) => job.folder === folder && !job.spec.simulate).map((job) => job.createdAt);
    return [{ folder, at: Math.max(0, ...at) }];
  });
}

/** Updates the accounts `pick` takes, with nobody there. Answers those that are in line. */
export async function updateByItself(pick: (accounts: readonly Looked[]) => string[]): Promise<string[]> {
  await startPhone();
  const started: string[] = [];
  for (const folder of pick(askable())) {
    try {
      if ((await queueOnPhone([updateSpecOf(folder)!], { update: true, unasked: true })).length > 0) started.push(folder);
    } catch (error) {
      console.warn("A scheduled update couldn't be put in line.", error instanceof Error ? error.message : "");
    }
  }
  return started;
}

/** Looks for new posts of the accounts `pick` takes, with nobody there. What is known of the others stays. */
export async function checkByItself(pick: (accounts: readonly Looked[]) => string[]): Promise<string[]> {
  await startPhone();
  const wanted = pick(askable());
  if (!phone.state || wanted.length === 0 || phone.check?.status === "checking") return [];
  await beginCheck(wanted, (phone.check?.rows ?? []).filter(({ folder }) => !wanted.includes(folder)));
  return wanted;
}

export async function stopCheckOnPhone(): Promise<void> {
  await stopPhoneCheck();
  await read(["check"]);
}

/** Opens the sign-in of the account's site. True once the phone has a session, or needs none. */
export async function signInFor(folder: string): Promise<boolean> {
  const spec = updateSpecOf(folder);
  const missing = spec && missingSignIn(spec);
  // One that has a session was refused all the same, so it is made anew.
  const site = missing?.site ?? (spec && PHONE_SIGN_IN[siteKey(spec) as SiteId] ? (siteKey(spec) as SiteId) : null);
  if (!site) return true;
  const done = await signInOnPhone(site);
  await read([]);
  return done;
}

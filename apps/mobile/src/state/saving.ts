/**
 * The engines that save to this phone, and when they may run: while the app is on the screen, and behind it for as long
 * as Android's service or job lets them (ADR-41). Not in React, as saving goes on when the app's screens are gone. There
 * is one set of engines at a time, whoever made it, as two would write the same files.
 */
import { AppState } from "react-native";
import { PC_LIMITS_BEFORE } from "@grabberx/shared/lib/at-once";
import { beginSaving, endSaving, onSavingStop, planSaving, tellSaving } from "../../modules/phone-services";
import { isCharging, isPowerSaving, isUnmetered, onPowerSaving } from "../../modules/system";
import { BackgroundRun, keepsUp, keepWork, Patience, thumbWork } from "../core/background";
import type { Work } from "../core/background";
import type { KeepEngine } from "../core/keep-engine";
import type { SaveCondition, ThumbEngine } from "../core/thumb-engine";
import { DEFAULT_PREFS } from "./storage";
import type { Prefs } from "./storage";
import { otherWorks } from "./work";

export interface Engines {
  thumbs: ThumbEngine;
  keep: KeepEngine;
}

/** A job is stopped by Android after 10 minutes; this leaves it time to end by itself. */
const JOB_MS = 9 * 60_000;
/** A job has less time to wait for a PC that is busy. */
const JOB_LEFT_MS = 60_000;

let engines: Engines | null = null;
/** Goes up when the engines pass to someone else, so what was still making its own lets go. */
let turn = 0;
let prefs: Prefs = DEFAULT_PREFS;
/** Null until the app or a job has read whether this phone is paired: until then nothing is said to Android. */
let paired: boolean | null = null;
let transfers = PC_LIMITS_BEFORE.transfers;
let inFront = false;
let byJob = false;
let jobOver = false;
/** The person pressed Stop in the notification: nothing more is saved until they open the app again. */
let stoppedByHand = false;
/** Reads the library again; there while the app's own screens are. */
let refreshLibrary: (() => Promise<void>) | null = null;
let planned = "";

const batterySaving = () => prefs.pauseOnBatterySaver && isPowerSaving();

/** Whether anything may be saved now, as far as where the app is goes. */
export const maySave = (): boolean => inFront || run.on || byJob;

/** What the person's own conditions wait for. A phone that can't tell doesn't wait. */
export function savingBlockedBy(): SaveCondition | null {
  if (prefs.onlyWhenCharging && isCharging() === false) return "charging";
  // A job shows nothing, so it never uses mobile data, whatever the setting.
  if ((prefs.onlyUnmetered || byJob) && isUnmetered() === false) return "unmetered";
  return null;
}

function works(): Work[] {
  const own = engines ? [thumbWork(engines.thumbs.snapshot(), prefs.thumbs), keepWork(engines.keep.snapshot(), batterySaving())] : [];
  return [...own.filter((work) => work !== null), ...otherWorks()];
}

/** Something is left that a charger or Wi-Fi would let through, which Android can tell of. */
function waitsForPhone(): boolean {
  if (!engines) return false;
  const waiting = [engines.thumbs.snapshot().waiting, engines.keep.snapshot().waiting];
  return waiting.some((reason) => reason === "charging" || reason === "unmetered");
}

const run = new BackgroundRun({
  shell: { begin: beginSaving, tell: tellSaving, end: endSaving },
  works,
  onEnd: () => {
    const soon = waitsForPhone();
    apply();
    if (!inFront) plan(soon);
  },
});

function apply(): void {
  if (!engines) return;
  const { thumbs, keep } = engines;
  const atOnce = Math.min(prefs.keep.workers, transfers);
  const saving = batterySaving();
  thumbs.setWorkers(atOnce);
  thumbs.setBatterySaving(saving);
  thumbs.setForeground(maySave());
  thumbs.setWants(prefs.thumbs);
  keep.setWorkers(atOnce);
  keep.setHeld(!maySave() || saving);
}

/** Has Android look for new files now and then with the app closed, and with `soon` once its conditions are met. */
function plan(soon = false): void {
  // A job waits with it to its end: taking one off Android's list would stop it if it is the one that runs.
  if (paired === null || byJob) return;
  const on = paired && prefs.saveInBackground && !stoppedByHand;
  const next = { periodic: on && keepsUp(prefs), soon: on && soon, charging: prefs.onlyWhenCharging };
  const said = JSON.stringify(next);
  // One that ran is gone, so `soon` is always said again.
  if (said === planned && !next.soon) return;
  planned = said;
  planSaving(next);
}

onPowerSaving(() => apply());
onSavingStop((reason) => {
  if (reason === "job") jobOver = true;
  if (reason === "person") stoppedByHand = true;
  run.end();
});

/** The settings and the pairing that saving goes by. Called whenever either changes. */
export function setSaving(change: { paired?: boolean; prefs?: Prefs }): void {
  const before = prefs;
  paired = change.paired ?? paired;
  prefs = change.prefs ?? prefs;
  apply();
  if (before.onlyWhenCharging !== prefs.onlyWhenCharging || before.onlyUnmetered !== prefs.onlyUnmetered) nudge();
  if (!prefs.saveInBackground || paired === false) run.end();
  plan();
}

/** How many files the PC sends to this phone at once. */
export function setPcTransfers(count: number): void {
  if (count === transfers) return;
  transfers = count;
  apply();
}

function nudge(): void {
  engines?.thumbs.nudge();
  engines?.keep.nudge();
}

/** The app came to the screen, or left it. */
export function setAppInFront(on: boolean): void {
  inFront = on;
  if (on) {
    stoppedByHand = false;
    run.end();
    plan();
  } else if (paired && prefs.saveInBackground && !stoppedByHand && !run.leave()) plan(waitsForPhone());
  apply();
}

/** `refresh` is the app's own read of the library, null when its screens are gone. */
export function setLibraryRefresh(refresh: (() => Promise<void>) | null): void {
  refreshLibrary = refresh;
}

/** Stops whatever engines run, before others are made. */
export async function takeOver(): Promise<void> {
  turn += 1;
  const before = engines;
  engines = null;
  await Promise.all([before?.thumbs.stop(), before?.keep.stop()]);
}

/** Starts these, as the settings say. */
export function runEngines(next: Engines): void {
  engines = next;
  apply();
  next.thumbs.start();
  next.keep.start();
}

/** What Android runs without the app's screens: `hold` keeps the app's timers going under the service, `job` looks for new files. */
export async function runSavingTask({ kind }: { kind?: string } = {}): Promise<void> {
  if (kind === "job") await runJob();
  else await run.ended();
}

async function runJob(): Promise<void> {
  // Whatever there is to save is being saved.
  if (AppState.currentState === "active" || run.on || byJob) return;
  byJob = true;
  jobOver = false;
  const until = Date.now() + JOB_MS;
  let cutShort = false;
  let mine = turn;
  const isMine = () => turn === mine && !jobOver;
  const ownSet = refreshLibrary === null;
  try {
    if (refreshLibrary) {
      apply();
      await refreshLibrary().catch(() => {});
      nudge();
    } else {
      await takeOver();
      mine = turn;
      const { makeEngines } = await import("./saving-job");
      const made = await makeEngines(isMine);
      if (!made) return;
      runEngines(made);
    }
    const patience = new Patience(Date.now(), JOB_LEFT_MS);
    while (isMine() && !inFront && patience.goOn(works(), Date.now())) {
      cutShort = Date.now() >= until;
      if (cutShort) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    cutShort ||= jobOver && works().some(({ working }) => working);
  } finally {
    const soon = cutShort || waitsForPhone();
    byJob = false;
    if (ownSet && turn === mine) await takeOver();
    apply();
    plan(soon && !inFront);
  }
}

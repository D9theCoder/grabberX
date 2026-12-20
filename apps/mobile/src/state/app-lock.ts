import { AppState } from "react-native";
import { authenticate, elapsedRealtime, hideInRecents, lockStatus, readChoices, setChoice } from "../../modules/phone-services";
import type { AuthResult } from "../../modules/phone-services";

/**
 * The app lock: on, the app opens covered until the phone's fingerprint, face or screen lock says it's the owner, and
 * covers itself again after it has been away for the chosen time. Kept outside React so the cover is up before the
 * first frame and a prompt from Settings can say it's the one that took the app away.
 */

/** "Right away" still lets a quick trip to Android's own screens (a permission, the share sheet) come back open. */
export const RIGHT_AWAY_GRACE_MS = 5000;

const start = readChoices();
let enabled = start.lock === "on";
let afterMs = seconds(start.lockAfter);
let locked = enabled;
let leftAt: { at: number; steady: boolean } | null = null;
let asking = 0;
let shown = false;
const listeners = new Set<() => void>();

function seconds(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed * 1000 : 0;
}

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeLock(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const isLocked = () => locked;
/** The launch screen is gone, so Android's prompt shows over the app and not behind the launch screen. */
export const isShown = () => shown;

export function markShown(): void {
  if (shown) return;
  shown = true;
  emit();
}
export const lockEnabled = () => enabled;

/**
 * Whether being away `awayMs` locks the app, given the choice. Time that ran backwards means the clock was set back
 * while away, which must not open the app.
 */
export function locksAfter(awayMs: number, choiceMs: number): boolean {
  return awayMs < 0 || awayMs >= Math.max(choiceMs, RIGHT_AWAY_GRACE_MS);
}

/** Now, by a clock that setting the time doesn't move where the build has one, else the wall clock. */
export function awayClock(): { at: number; steady: boolean } {
  const steady = elapsedRealtime();
  return steady === null ? { at: Date.now(), steady: false } : { at: steady, steady: true };
}

/** How long the app was away between two readings of `awayClock`; negative when they can't be compared or time ran back. */
export function awayBetween(left: { at: number; steady: boolean }, back: { at: number; steady: boolean }): number {
  return left.steady === back.steady ? back.at - left.at : -1;
}

/** Asks for the fingerprint, face or screen lock. Leaving the app for Android's own prompt doesn't count as away. */
export async function confirmOwner(title: string): Promise<AuthResult> {
  asking++;
  try {
    return await authenticate(title);
  } finally {
    asking--;
    leftAt = null;
  }
}

/**
 * Takes the cover off once the phone says it's the owner. A phone whose screen lock was taken away since has nothing
 * to ask with, so the lock turns itself off rather than shut the owner out; anyone could open that phone anyway.
 */
export async function unlock(): Promise<AuthResult | "gone"> {
  if (lockStatus() !== "ready") {
    setLock(false);
    return "gone";
  }
  const result = await confirmOwner("Unlock grabberX");
  if (result === "ok") {
    locked = false;
    emit();
  }
  return result;
}

export function setLock(on: boolean): void {
  enabled = on;
  setChoice("lock", on ? "on" : "off");
  if (!on) locked = false;
  hideInRecents(on);
  emit();
}

export function setLockAfter(value: string): void {
  afterMs = seconds(value);
  setChoice("lockAfter", value);
}

AppState.addEventListener("change", (state) => {
  if (!enabled) return;
  if (state === "background") {
    if (asking === 0 && !locked) leftAt = awayClock();
    return;
  }
  if (state === "active" && leftAt !== null) {
    const away = awayBetween(leftAt, awayClock());
    leftAt = null;
    if (locksAfter(away, afterMs)) {
      locked = true;
      emit();
    }
  }
});

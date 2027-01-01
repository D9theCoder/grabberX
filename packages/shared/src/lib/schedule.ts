/** Time logic for automatic updates. Pure: every function takes the current time instead of reading a clock. */

export type ScheduleFrequency =
  /** A local wall-clock time, "HH:MM", 24-hour. */
  | { kind: "daily"; time: string }
  /** Elapsed hours between passes, so a pass never drifts across a daylight-saving change. */
  | { kind: "everyHours"; hours: number };

export interface ScheduleSettings {
  enabled: boolean;
  frequency: ScheduleFrequency;
}

export const DEFAULT_SCHEDULE: ScheduleSettings = { enabled: false, frequency: { kind: "daily", time: "03:00" } };

export const MIN_INTERVAL_HOURS = 1;
export const MAX_INTERVAL_HOURS = 168;
/** A due time that passed this recently is simply due now, not missed while the app was closed. */
const CATCH_UP_GRACE_MS = 5 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** What the scheduler remembers between launches, in `.gather/schedule.json`. */
export interface ScheduleState {
  nextDueAt?: string;
  /** `frequencyKey` of the settings that produced `nextDueAt`, so a change replans from now. */
  frequency?: string;
}

export interface PassResult {
  saved: number;
  /** Accounts that saved at least one file. */
  accounts: number;
  failed: number;
  authFailed: number;
}

/** Stable identity of a frequency, so a changed setting replans and an unchanged one does not. */
export function frequencyKey(frequency: ScheduleFrequency): string {
  return frequency.kind === "daily" ? `daily:${frequency.time}` : `every:${frequency.hours}`;
}

/**
 * The first pass strictly after `after`. A daily time is built from local calendar fields, so 03:00 stays 03:00
 * across daylight saving; a time that doesn't exist that morning rolls into the next hour and still runs once.
 */
export function nextRunAt(frequency: ScheduleFrequency, after: Date): Date {
  if (frequency.kind === "everyHours") {
    const hours = Math.min(MAX_INTERVAL_HOURS, Math.max(MIN_INTERVAL_HOURS, Math.floor(frequency.hours)));
    return new Date(after.getTime() + hours * HOUR_MS);
  }
  const match = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(frequency.time.trim());
  const [hours, minutes] = match ? [Number(match[1]), Number(match[2])] : [0, 0];
  const on = (day: number) => new Date(after.getFullYear(), after.getMonth(), day, hours, minutes);
  const today = on(after.getDate());
  return today.getTime() > after.getTime() ? today : on(after.getDate() + 1);
}

/**
 * A due time well past means grabberX was closed then: one catch-up pass, not one per day missed. Just past
 * means due now (timers fire late). No due time, or one for another frequency, is replanned from now, and so is one
 * further off than the next pass can be: the clock was ahead when it was saved, and updates would wait for that day.
 */
export function planSchedule(
  frequency: ScheduleFrequency,
  saved: ScheduleState,
  now: Date,
): { nextDueAt: Date; catchUp: boolean } {
  const savedAt = saved.frequency === frequencyKey(frequency) ? Date.parse(saved.nextDueAt ?? "") : NaN;
  const next = nextRunAt(frequency, now);
  if (!Number.isFinite(savedAt) || savedAt > next.getTime()) return { nextDueAt: next, catchUp: false };
  return { nextDueAt: new Date(savedAt), catchUp: now.getTime() - savedAt > CATCH_UP_GRACE_MS };
}

const countNoun = (noun: string, count: number) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** Null when nothing happened. Failures come first: a pass that keeps failing is what the notification is for. */
export function passNotification({ saved, accounts, failed, authFailed }: PassResult): string | null {
  const whole = (value: number) => Math.max(0, Math.floor(value));
  if (whole(failed) > 0) {
    const text = `Update failed for ${countNoun("account", whole(failed))}`;
    return authFailed > 0 ? `${text}: the site asks you to sign in again` : `${text}.`;
  }
  if (whole(saved) === 0) return null;
  return `${countNoun("new file", whole(saved))} from ${countNoun("account", whole(accounts))}`;
}

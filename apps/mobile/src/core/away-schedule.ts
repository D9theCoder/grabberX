/** The PC's schedule, kept by this phone while the PC is away (ADR-62): what it does then, and for which accounts. Pure. */
import { DEFAULT_SCHEDULE, planSchedule } from "@grabberx/shared/lib/schedule";
import type { ScheduleSettings, ScheduleState } from "@grabberx/shared/lib/schedule";

export type AwayUpdates = "off" | "wifi" | "any";

export const AWAY_UPDATES: { value: AwayUpdates; label: string; hint?: string }[] = [
  { value: "off", label: "Off" },
  { value: "wifi", label: "On Wi-Fi", hint: "Waits for a network that isn't metered." },
  { value: "any", label: "On any network", hint: "May use a lot of mobile data." },
];

/** Begins the ids of downloads nobody asked for. Also in AwayWork.kt. */
export const AUTO_RUN = "phone-auto-";

/** An account, and when it was last asked about; 0 for never. */
export interface Looked {
  folder: string;
  at: number;
}

export interface AwayState extends ScheduleState {
  /** When each account was last asked about by itself, by folder name. */
  looked: Record<string, number>;
}

/**
 * Android gives a closed app about ten minutes at a time, and a phone has no count of what a site still allows, so one
 * pass asks only this many accounts. Those that waited longest go first, so that all of them have their turn.
 */
export const PASS_MOST = 30;
/** Hourly updates on the PC are spread by how often an account posts. The phone leaves an account alone for this long. */
const AGAIN_MS = 6 * 60 * 60_000;

export function pickAccounts(accounts: readonly Looked[], looked: Readonly<Record<string, number>>, now: number): string[] {
  // A clock that was ahead must not hold an account back until then.
  const lastOf = ({ folder, at }: Looked) => Math.max(...[at, Object.hasOwn(looked, folder) ? looked[folder]! : 0].map((time) => (time > now ? 0 : time)));
  return accounts
    .map((account) => ({ folder: account.folder, last: lastOf(account) }))
    .filter(({ last }) => now - last >= AGAIN_MS)
    .sort((a, b) => a.last - b.last || (a.folder < b.folder ? -1 : 1))
    .slice(0, PASS_MOST)
    .map(({ folder }) => folder);
}

/** An update already gets the new posts, so a check is only for someone who wants to hear of them and no more. */
export function awayWork({ updates, tellNew, schedule }: { updates: AwayUpdates; tellNew: boolean; schedule: ScheduleSettings | undefined }): "update" | "check" | null {
  if (updates !== "off" && schedule?.enabled) return "update";
  return tellNew ? "check" : null;
}

/** When the next pass is. Without a schedule on the PC, a check goes once a day. */
export function nextPass(schedule: ScheduleSettings | undefined, state: ScheduleState, now: Date): Date {
  return planSchedule((schedule?.enabled ? schedule : DEFAULT_SCHEDULE).frequency, state, now).nextDueAt;
}

export function parseAway(text: string | null): AwayState {
  const value = JSON.parse(text ?? "null") as Partial<AwayState> | null;
  const looked = Object.entries(value?.looked ?? {}).filter(([, at]) => typeof at === "number" && Number.isFinite(at));
  return {
    ...(typeof value?.nextDueAt === "string" ? { nextDueAt: value.nextDueAt } : {}),
    ...(typeof value?.frequency === "string" ? { frequency: value.frequency } : {}),
    looked: Object.fromEntries(looked),
  };
}

/** Changing the PC's settings from the phone. */
import type { DriveSettingsPatch, PhoneDrive } from "@grabberx/shared/lib/drive";
import type { PhoneAction } from "@grabberx/shared/lib/mobile-actions";
import type { ScheduleFrequency } from "@grabberx/shared/lib/schedule";
import { DEFAULT_SCHEDULE } from "@grabberx/shared/lib/schedule";
import type { PcSettings, PhoneSettings } from "./api";

/** Sections that hold nothing but the PC's settings. */
const PC_ONLY = new Set<string>(["downloads"]);

/**
 * The sections there are now, and the one in front. Without the PC its settings are left out, not shown empty or
 * waiting; the section last chosen comes back with it.
 */
export function sectionsNow<Tab extends { id: string }>(tabs: readonly Tab[], chosen: Tab["id"], away: boolean): { tabs: readonly Tab[]; current: Tab["id"] } {
  const here = away ? tabs.filter(({ id }) => !PC_ONLY.has(id)) : tabs;
  return { tabs: here, current: here.some(({ id }) => id === chosen) ? chosen : (here[0]?.id ?? chosen) };
}

export type SettingsChange =
  | { settings: Partial<PhoneSettings> }
  | { drive: DriveSettingsPatch }
  | { driveAction: "drive.sync" };

export function changeAction(change: SettingsChange): PhoneAction {
  if ("settings" in change) return { action: "settings.save", patch: change.settings };
  if ("drive" in change) return { action: "drive.save", patch: change.drive };
  return { action: change.driveAction };
}

/** The settings as they will be once the PC has taken the change, so a switch doesn't spring back while it saves. */
export function applyChange(current: PcSettings, change: SettingsChange): PcSettings {
  if ("settings" in change) return { ...current, settings: { ...current.settings, ...change.settings } };
  if ("drive" in change && current.drive) return { ...current, drive: applyDrivePatch(current.drive, change.drive) };
  return current;
}

function applyDrivePatch(drive: PhoneDrive, patch: DriveSettingsPatch): PhoneDrive {
  const { accounts, ...rest } = patch;
  return {
    ...drive,
    ...rest,
    accounts: accounts ? drive.accounts.map((row) => ({ ...row, selected: accounts.includes(row.folder) })) : drive.accounts,
  };
}

/** Null for anything that isn't a whole number; the PC checks the range. */
export function wholeNumber(raw: string): number | null {
  const trimmed = raw.trim();
  return /^\d{1,9}$/.test(trimmed) ? Number(trimmed) : null;
}

export function cookiesPatch(browser: PhoneSettings["cookies"]["browser"], profile: string): Partial<PhoneSettings> {
  const trimmed = profile.trim();
  return { cookies: trimmed ? { browser, profile: trimmed } : { browser } };
}

const DEFAULT_HOURS = 24;

/** The other kind of frequency starts from its own default. */
export function frequencyOfKind(kind: ScheduleFrequency["kind"]): ScheduleFrequency {
  return kind === "daily" ? DEFAULT_SCHEDULE.frequency : { kind: "everyHours", hours: DEFAULT_HOURS };
}

/** Changing the PC's settings from the phone. */
import type { DriveSettingsPatch, PhoneDrive } from "@grabberx/shared/lib/drive";
import type { PhoneAction } from "@grabberx/shared/lib/mobile-actions";
import type { OfflineSettingsPatch, PhoneOfflineSettings } from "@grabberx/shared/lib/offline";
import type { ScheduleFrequency } from "@grabberx/shared/lib/schedule";
import { DEFAULT_SCHEDULE } from "@grabberx/shared/lib/schedule";
import type { PcSettings, PhoneSettings } from "./api";

export type SettingsChange =
  | { settings: Partial<PhoneSettings> }
  | { offline: OfflineSettingsPatch }
  | { drive: DriveSettingsPatch }
  | { driveAction: "drive.sync" | "drive.clearCache" }
  | { offlineAction: "offline.retry" };

export function changeAction(change: SettingsChange): PhoneAction {
  if ("settings" in change) return { action: "settings.save", patch: change.settings };
  if ("offline" in change) return { action: "offline.save", patch: change.offline };
  if ("drive" in change) return { action: "drive.save", patch: change.drive };
  if ("offlineAction" in change) return { action: change.offlineAction };
  return { action: change.driveAction };
}

/** The settings as they will be once the PC has taken the change, so a switch doesn't spring back while it saves. */
export function applyChange(current: PcSettings, change: SettingsChange): PcSettings {
  if ("settings" in change) return { ...current, settings: { ...current.settings, ...change.settings } };
  if ("offline" in change) return { ...current, offline: applyOfflinePatch(current.offline, change.offline) };
  if ("drive" in change && current.drive) return { ...current, drive: applyDrivePatch(current.drive, change.drive) };
  return current;
}

/** One account's rule goes into the rules as the PC puts it there; the rest of a patch replaces what it names. */
export function applyOfflinePatch(offline: PhoneOfflineSettings, patch: OfflineSettingsPatch): PhoneOfflineSettings {
  const { accountRule, ...rest } = patch;
  const next = { ...offline, ...(rest as Partial<PhoneOfflineSettings>) };
  if (!accountRule) return next;
  const key = accountRule.folder.toLowerCase();
  const others = Object.fromEntries(Object.entries(next.accountRules ?? {}).filter(([name]) => name.toLowerCase() !== key));
  const rule = accountRule.rule;
  return { ...next, accountRules: rule ? { ...others, [accountRule.folder]: rule } : others };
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

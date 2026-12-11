/** Changing the PC's settings from the phone. */
import type { PhoneAction } from "@/lib/mobile-actions";
import type { OfflineSettingsPatch } from "@/lib/offline";
import type { ScheduleFrequency } from "@/lib/schedule";
import { DEFAULT_SCHEDULE } from "@/lib/schedule";
import type { PcSettings, PhoneSettings } from "./api";

export type SettingsChange = { settings: Partial<PhoneSettings> } | { offline: OfflineSettingsPatch };

export function changeAction(change: SettingsChange): PhoneAction {
  return "settings" in change ? { action: "settings.save", patch: change.settings } : { action: "offline.save", patch: change.offline };
}

/** The settings as they will be once the PC has taken the change, so a switch doesn't spring back while it saves. */
export function applyChange(current: PcSettings, change: SettingsChange): PcSettings {
  return "settings" in change
    ? { ...current, settings: { ...current.settings, ...change.settings } }
    : { ...current, offline: { ...current.offline, ...(change.offline as Partial<PcSettings["offline"]>) } };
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

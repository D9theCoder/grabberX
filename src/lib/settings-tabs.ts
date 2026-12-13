const SETTINGS_TABS = ["general", "downloads", "motion", "phones", "offline", "drive"] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number];

export function settingsTabOf(value: unknown): SettingsTab {
  return SETTINGS_TABS.find((tab) => tab === value) ?? "general";
}

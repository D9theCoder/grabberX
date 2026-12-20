const SETTINGS_TABS = ["general", "downloads", "motion", "phones", "storage", "drive"] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number];

export function settingsTabOf(value: unknown): SettingsTab {
  // What Storage was called up to 1.2.0.
  if (value === "offline") return "storage";
  return SETTINGS_TABS.find((tab) => tab === value) ?? "general";
}

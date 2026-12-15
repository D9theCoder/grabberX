import { DEFAULT_ADVANCED } from "./spec";
import type { Advanced, Layout, Media } from "./spec";

export type DatePreset = "all" | "30d" | "year" | "custom";

export const DATE_OPTIONS: ReadonlyArray<{ value: DatePreset; label: string }> = [
  { value: "all", label: "Any time" },
  { value: "30d", label: "Last 30 days" },
  { value: "year", label: "This year" },
  { value: "custom", label: "Custom range" },
];

function toIsoDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function datePresetRange(preset: DatePreset, today: Date): { dateFrom?: string; dateTo?: string } {
  if (preset === "year") return { dateFrom: `${today.getFullYear()}-01-01` };
  if (preset !== "30d" && preset !== "custom") return {};
  const from = new Date(today);
  from.setDate(from.getDate() - 30);
  // Custom starts as the last 30 days, written out, so its pickers open on recent dates instead of empty.
  return preset === "custom" ? { dateFrom: toIsoDate(from), dateTo: toIsoDate(today) } : { dateFrom: toIsoDate(from) };
}

export const LAYOUT_LABELS: Record<Layout["kind"], string> = {
  byType: "By type",
  byTypeYear: "By type + year",
  byMonth: "Year / month",
  flat: "Flat",
  custom: "Custom",
};

export const MEDIA_LABELS: Record<Media, string> = { images: "Images", videos: "Videos", all: "All" };

/** Advanced keys whose value differs from the default, in a stable order. */
export function changedAdvancedKeys(advanced: Advanced, cookiesDefault: Advanced["cookies"]): (keyof Advanced)[] {
  const keys = new Set([...Object.keys(DEFAULT_ADVANCED), ...Object.keys(advanced)]) as Set<keyof Advanced>;
  return [...keys].filter((key) => {
    const baseline = key === "cookies" ? cookiesDefault : DEFAULT_ADVANCED[key];
    return JSON.stringify(advanced[key] ?? null) !== JSON.stringify(baseline ?? null);
  });
}

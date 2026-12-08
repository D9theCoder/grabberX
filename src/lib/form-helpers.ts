import { DEFAULT_ADVANCED } from "@/lib/spec";
import type { Advanced, Layout, Media } from "@/lib/spec";

export type DatePreset = "all" | "30d" | "year" | "custom";

export function toIsoDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function datePresetRange(
  preset: DatePreset,
  today: Date,
): { dateFrom?: string; dateTo?: string } {
  if (preset === "30d") {
    const from = new Date(today);
    from.setDate(from.getDate() - 30);
    return { dateFrom: toIsoDate(from) };
  }
  if (preset === "year") return { dateFrom: `${today.getFullYear()}-01-01` };
  return {};
}

export type LayoutKind = Layout["kind"];

export const LAYOUT_LABELS: Record<LayoutKind, string> = {
  byType: "By type",
  byTypeYear: "By type + year",
  byMonth: "Year / month",
  flat: "Flat",
  custom: "Custom",
};

export const MEDIA_LABELS: Record<Media, string> = {
  images: "Images",
  videos: "Videos",
  all: "All",
};

type AdvancedKey = keyof Advanced;

const ADVANCED_KEYS = Object.keys(DEFAULT_ADVANCED) as AdvancedKey[];

/** Advanced keys whose value differs from the default, in a stable order. */
export function changedAdvancedKeys(advanced: Advanced, cookiesDefault: Advanced["cookies"]): AdvancedKey[] {
  const keys = new Set<AdvancedKey>(ADVANCED_KEYS);
  for (const key of Object.keys(advanced) as AdvancedKey[]) keys.add(key);

  return [...keys].filter((key) => {
    const baseline = key === "cookies" ? cookiesDefault : DEFAULT_ADVANCED[key];
    return JSON.stringify(advanced[key] ?? null) !== JSON.stringify(baseline ?? null);
  });
}

export const DATE_OPTIONS: ReadonlyArray<{ value: DatePreset; label: string }> = [
  { value: "all", label: "Any time" },
  { value: "30d", label: "Last 30 days" },
  { value: "year", label: "This year" },
  { value: "custom", label: "Custom range" },
];

/**
 * How many album covers go across the Library's grid. "auto" is how it has always been: as many 168 px covers as the
 * window holds (five in the app's first window, more on a wide screen). The others fix it at two, four or six, as on
 * the phone.
 */
export const LIBRARY_COLUMNS = ["auto", "2", "4", "6"] as const;
export type LibraryColumns = (typeof LIBRARY_COLUMNS)[number];

export const LIBRARY_COLUMN_OPTIONS: { value: LibraryColumns; label: string }[] = [
  { value: "auto", label: "Fit window" },
  { value: "2", label: "2 per row" },
  { value: "4", label: "4 per row" },
  { value: "6", label: "6 per row" },
];

const FIXED = [2, 4, 6] as const;

export function parseLibraryColumns(value: unknown): LibraryColumns {
  return LIBRARY_COLUMNS.find((choice) => choice === value) ?? "auto";
}

/**
 * One step of a zoom (Ctrl+wheel or a pinch on the touchpad): `direction` 1 for more across, -1 for fewer. From
 * "auto", `shown` is how many it has across now, and the step goes to the nearest fixed count that way; where none
 * is, it stays.
 */
export function stepLibraryColumns(current: LibraryColumns, shown: number, direction: -1 | 1): LibraryColumns {
  const now = current === "auto" ? shown : Number(current);
  const next = direction > 0 ? FIXED.find((count) => count > now) : [...FIXED].reverse().find((count) => count < now);
  return next === undefined ? current : (String(next) as LibraryColumns);
}

/** The grid's columns, or nothing for "auto", whose columns are in the grid's own class. */
export function libraryColumnsTemplate(columns: LibraryColumns): string | undefined {
  return columns === "auto" ? undefined : `repeat(${columns}, minmax(0, 1fr))`;
}

export interface Mosaic {
  cells: readonly number[];
  grid: string;
  /** Extra classes for the first cell. */
  first: string;
}

const THREE: Mosaic = { cells: [0, 1, 2], grid: "grid-cols-[2fr_1fr] grid-rows-2", first: "row-span-2" };

/** How an album cover lays out `count` pictures, so one with few posts has no empty slot. Unknown or none keeps three. */
export function mosaicOf(count: number | undefined): Mosaic {
  if (count === 1) return { cells: [0], grid: "grid-cols-1 grid-rows-1", first: "" };
  if (count === 2) return { cells: [0, 1], grid: "grid-cols-2 grid-rows-1", first: "" };
  return THREE;
}

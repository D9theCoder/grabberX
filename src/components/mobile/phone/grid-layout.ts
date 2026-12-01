import type { GridSection } from "@/components/gallery/sections";

export const GRID_GAP = 2;
export const SECTION_HEADER_HEIGHT = 42;
export const COLUMN_CHOICES = [2, 3, 5] as const;

export interface SquareBlock {
  section: GridSection;
  /** Index of its first tile among all tiles. */
  first: number;
  /** Where its tiles start, from the top of the grid. */
  bodyTop: number;
  rows: number;
}

export interface SquareLayout {
  blocks: SquareBlock[];
  size: number;
  columns: number;
}

/** Square tiles, `columns` across, under a header per section. */
export function layoutSquares(sections: readonly GridSection[], width: number, columns: number): SquareLayout {
  const size = Math.max(0, (width - GRID_GAP * (columns - 1)) / columns);
  const blocks: SquareBlock[] = [];
  let top = 0;
  let first = 0;
  for (const section of sections) {
    const rows = Math.ceil(section.tiles.length / columns);
    blocks.push({ section, first, bodyTop: top + SECTION_HEADER_HEIGHT, rows });
    top += SECTION_HEADER_HEIGHT + rowsHeight(rows, size);
    first += section.tiles.length;
  }
  return { blocks, size, columns };
}

export function rowsHeight(rows: number, size: number): number {
  return rows <= 0 ? 0 : rows * size + (rows - 1) * GRID_GAP;
}

/** The tile at `(x, y)` from the grid's corner, clamping to the nearest one so a drag never drops out. */
export function squareTileAt({ blocks, size, columns }: SquareLayout, x: number, y: number): number | null {
  if (size <= 0) return null;
  const block = blocks.findLast((candidate) => candidate.bodyTop <= y) ?? blocks[0];
  if (!block) return null;
  const stride = size + GRID_GAP;
  const column = Math.max(0, Math.min(columns - 1, Math.floor(x / stride)));
  const row = Math.max(0, Math.min(block.rows - 1, Math.floor((y - block.bodyTop) / stride)));
  return block.first + Math.min(block.section.tiles.length - 1, row * columns + column);
}

/** The next column count after a pinch: spreading the fingers (`ratio` above 1) makes tiles bigger. */
export function pinchedColumns(columns: number, ratio: number): number {
  const at = COLUMN_CHOICES.findIndex((choice) => choice >= columns);
  const index = at < 0 ? COLUMN_CHOICES.length - 1 : at;
  const next = ratio > 1 ? index - 1 : index + 1;
  return COLUMN_CHOICES[Math.max(0, Math.min(COLUMN_CHOICES.length - 1, next))]!;
}

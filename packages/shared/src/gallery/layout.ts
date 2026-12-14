export interface Row {
  start: number;
  end: number;
  height: number;
  widths: number[];
  top: number;
}

/**
 * Packs items into rows that fill `width`, each row scaled so every tile keeps its aspect ratio.
 * The last row keeps the target height instead of stretching a few tiles across the page.
 */
export function justify(aspects: readonly number[], width: number, targetHeight: number, gap: number): Row[] {
  const rows: Row[] = [];
  if (width <= 0) return rows;
  let top = 0;
  let start = 0;
  let sum = 0;
  for (let index = 0; index < aspects.length; index++) {
    sum += aspects[index] ?? 1;
    const gaps = gap * (index - start);
    const stretch = sum * targetHeight + gaps >= width;
    if (!stretch && index < aspects.length - 1) continue;
    const height = stretch ? (width - gaps) / sum : targetHeight;
    const widths = aspects.slice(start, index + 1).map((aspect) => aspect * height);
    rows.push({ start, end: index + 1, height, widths, top });
    top += height + gap;
    start = index + 1;
    sum = 0;
  }
  return rows;
}

/** The first row for which `before` is false; `before` must hold for a leading run of rows only. */
function firstRowNot(rows: readonly Row[], before: (row: Row) => boolean): number {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (before(rows[mid]!)) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Rows that intersect [from, to), for rendering only what is near the viewport. */
export function visibleRows(rows: readonly Row[], from: number, to: number): Row[] {
  const out: Row[] = [];
  for (let index = firstRowNot(rows, (row) => row.top + row.height < from); index < rows.length; index++) {
    if (rows[index]!.top > to) break;
    out.push(rows[index]!);
  }
  return out;
}

export function rowOfIndex(rows: readonly Row[], index: number): Row | undefined {
  return rows.find((row) => index >= row.start && index < row.end);
}

/**
 * How far to scroll so the first post at or below `viewTop` stays where it was after the grid changed. `ids` names the
 * post of every tile. A post that is gone is passed over for the next one that stayed; 0 when none did.
 */
export function heldShift(
  before: { rows: readonly Row[]; ids: readonly string[] },
  after: { rows: readonly Row[]; ids: readonly string[] },
  viewTop: number,
): number {
  const first = before.rows.findIndex((row) => row.top + row.height > viewTop);
  if (first === -1) return 0;
  const now = new Map(after.ids.map((id, index) => [id, index]));
  for (const row of before.rows.slice(first)) {
    for (let index = row.start; index < row.end; index++) {
      const next = now.get(before.ids[index]!);
      const moved = next === undefined ? undefined : rowOfIndex(after.rows, next);
      if (moved) return moved.top - row.top;
    }
  }
  return 0;
}

/** Where each tile of a row starts. */
function leftsOf(row: Row, gap: number): number[] {
  let left = 0;
  return row.widths.map((width) => {
    const own = left;
    left += width + gap;
    return own;
  });
}

/** The tile in `row` whose horizontal centre is closest to `x`, for the up and down arrow keys. */
export function nearestInRow(row: Row, x: number, gap: number): number {
  const lefts = leftsOf(row, gap);
  const distances = row.widths.map((width, offset) => Math.abs(lefts[offset]! + width / 2 - x));
  return row.start + distances.indexOf(Math.min(...distances));
}

export function centreOf(row: Row, index: number, gap: number): number {
  const offset = index - row.start;
  return (leftsOf(row, gap)[offset] ?? 0) + (row.widths[offset] ?? 0) / 2;
}

/**
 * The tile at `(x, y)` inside the justified grid, clamping outside coordinates to the nearest edge tile
 * and snapping gaps to the nearest tile, so continuous drag-select never drops when crossing a gap.
 */
export function tileAt(rows: readonly Row[], x: number, y: number, gap: number): number | null {
  if (rows.length === 0) return null;
  const found = firstRowNot(rows, (row) => y >= row.top + row.height + gap / 2);
  const row = rows[Math.min(found, rows.length - 1)]!;
  const lefts = leftsOf(row, gap);
  const offset = row.widths.findIndex((width, at) => x < lefts[at]! + width + gap / 2);
  return row.start + (offset === -1 ? row.widths.length - 1 : offset);
}

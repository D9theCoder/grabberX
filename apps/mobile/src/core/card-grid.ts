/**
 * Where each album card of the Library sits, for any number across. Every part of a card has a set height (the
 * names and counts sit in boxes of their own), so a card's size at a column count that isn't on screen is known
 * exactly: a pinch can draw the covers where the next grid will have them and hand over to it without a jump.
 */
import { clamp } from "@grabberx/shared/lib/motion-core";
import { HOME_COLUMN_CHOICES } from "./library";
import type { HomeColumns } from "./library";

interface Density {
  /** Room left and right of the whole grid, and around each cover inside its card. */
  listInset: number;
  cardInset: number;
  /** Above the name, the name's line, the count's line (none: no count), and under the card. */
  nameGap: number;
  name: number;
  count: number;
  bottom: number;
  /** The name in the small type. */
  smallName: boolean;
}

const DENSITY: Record<HomeColumns, Density> = {
  2: { listInset: 9, cardInset: 7, nameGap: 8, name: 20, count: 18, bottom: 20, smallName: false },
  4: { listInset: 6, cardInset: 4, nameGap: 6, name: 18, count: 16, bottom: 14, smallName: true },
  // Too narrow for "1,234 files": the count is still read out.
  6: { listInset: 5, cardInset: 3, nameGap: 4, name: 16, count: 0, bottom: 10, smallName: true },
};

export interface CardLayout {
  columns: HomeColumns;
  listInset: number;
  /** One card, its cover included, across and down. */
  cardWidth: number;
  height: number;
  cardInset: number;
  /** The cover's side. */
  cover: number;
  nameGap: number;
  nameHeight: number;
  countHeight: number;
  bottom: number;
  smallName: boolean;
}

/** `fontScale` is the phone's text size, which the name and count lines grow with. */
export function cardLayout(width: number, columns: HomeColumns, fontScale = 1): CardLayout {
  const density = DENSITY[columns];
  const cardWidth = (width - 2 * density.listInset) / columns;
  const cover = cardWidth - 2 * density.cardInset;
  const nameHeight = Math.ceil(density.name * fontScale);
  const countHeight = Math.ceil(density.count * fontScale);
  return {
    columns,
    listInset: density.listInset,
    cardWidth,
    cardInset: density.cardInset,
    cover,
    nameGap: density.nameGap,
    nameHeight,
    countHeight,
    bottom: density.bottom,
    smallName: density.smallName,
    height: cover + density.nameGap + nameHeight + countHeight + density.bottom,
  };
}

/** Every column count's layout, in the order of `HOME_COLUMN_CHOICES`. */
export function cardLayouts(width: number, fontScale = 1): CardLayout[] {
  return HOME_COLUMN_CHOICES.map((columns) => cardLayout(width, columns, fontScale));
}

/** A card's cover, from the left of the screen and the top of the first row. */
export function coverSpot(layout: CardLayout, index: number): { x: number; y: number; size: number } {
  const row = Math.floor(index / layout.columns);
  const column = index % layout.columns;
  return { x: layout.listInset + column * layout.cardWidth + layout.cardInset, y: row * layout.height, size: layout.cover };
}

/** What a list of cards has around them: the title above, the room under the last row, and the list's own height. */
export interface CardFrame {
  header: number;
  bottom: number;
  view: number;
}

export function maxCardOffset(layout: CardLayout, count: number, frame: CardFrame): number {
  const rows = Math.ceil(count / layout.columns);
  return Math.max(0, frame.header + rows * layout.height + frame.bottom - frame.view);
}

/** The card at `x` across and `y` down from the top of the first row; the last one past the end, none above. */
export function cardAt(layout: CardLayout, count: number, x: number, y: number): number | null {
  if (count === 0 || y < 0) return null;
  const row = Math.floor(y / layout.height);
  const column = clamp(Math.floor((x - layout.listInset) / layout.cardWidth), 0, layout.columns - 1);
  return Math.min(count - 1, row * layout.columns + column);
}

/**
 * Where the list goes when it changes from `before` to `after`, scrolled to `offset`, so that the card under `at`
 * (on the list, from its top) stays under it: the same part of the card, as far as the grid lets it. Above the first
 * row the title stays where it is.
 */
export function heldCardOffset(
  before: CardLayout,
  after: CardLayout,
  count: number,
  offset: number,
  at: { x: number; y: number },
  frame: CardFrame,
): number {
  const y = offset + at.y - frame.header;
  const index = cardAt(before, count, at.x, y);
  const end = maxCardOffset(after, count, frame);
  if (index === null) return clamp(offset, 0, end);
  const row = Math.floor(index / before.columns);
  const fraction = clamp((y - row * before.height) / before.height, 0, 1);
  const top = Math.floor(index / after.columns) * after.height;
  return clamp(frame.header + top + fraction * after.height - at.y, 0, end);
}

/** Where a list made scrolled to `offset` starts: the first card of the row there, and how far into it. */
export function cardOpening(layout: CardLayout, count: number, offset: number, header: number): { index: number; into: number } {
  const y = offset - header;
  if (count === 0 || y <= 0) return { index: 0, into: y };
  const row = Math.min(Math.floor(y / layout.height), Math.ceil(count / layout.columns) - 1);
  return { index: row * layout.columns, into: y - row * layout.height };
}

/** The cards in sight, in any of `layouts` scrolled to its own `offsets`. */
export function cardsInSight(layouts: readonly CardLayout[], offsets: readonly number[], count: number, frame: CardFrame): number[] {
  let first = count;
  let last = -1;
  layouts.forEach((layout, at) => {
    const top = offsets[at]! - frame.header;
    const from = Math.max(0, Math.floor(top / layout.height)) * layout.columns;
    const to = (Math.floor((top + frame.view) / layout.height) + 1) * layout.columns - 1;
    first = Math.min(first, from);
    last = Math.max(last, to);
  });
  last = Math.min(last, count - 1);
  const shown: number[] = [];
  for (let index = first; index <= last; index++) shown.push(index);
  return shown;
}

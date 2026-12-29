/** The rules behind the app's looks that don't need a screen to be checked. */
import { isAlbumNamed } from "@grabberx/shared/lib/album-name";
import { formatCount } from "@grabberx/shared/lib/format";
import type { AlbumCard } from "./library";

export type Look = "classic" | "glass" | "material";

export const LOOKS: { value: Look; label: string; spoken?: string }[] = [
  { value: "classic", label: "Classic" },
  { value: "glass", label: "Liquid Glass" },
  { value: "material", label: "Expressive", spoken: "Material 3 Expressive" },
];

export function parseLook(text: string | null): Look {
  return LOOKS.find((look) => look.value === text?.trim())?.value ?? "classic";
}

const MINOR_WORDS = new Set(["a", "an", "and", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to", "with"]);

/** "1 file", "2,000 files". */
export const counted = (n: number, word: string) => `${formatCount(n)} ${n === 1 ? word : `${word}s`}`;

/** "Offline on phones" → "Offline on Phones". A word with a capital of its own, like grabberX or PC, is left alone. */
export function titleCase(text: string): string {
  const words = text.split(" ");
  return words
    .map((word, index) => {
      if (word !== word.toLowerCase()) return word;
      if (index > 0 && index < words.length - 1 && MINOR_WORDS.has(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

export interface TabScroll {
  /** The furthest the list got the way that agrees with the bar. Travel back the other way is measured from here. */
  y: number;
  small: boolean;
}

export interface ScrollPosition {
  y: number;
  contentHeight?: number;
  layoutHeight?: number;
}

const NEAR_TOP = 32;
const DOWN_TRAVEL = 48;
const UP_TRAVEL = 32;
/** A list that scrolls no further than this has nothing to make room for. */
const SHORT = 120;
const NEAR_BOTTOM = 24;

/** The tab bar shrinks on the way down and comes back on the way up, once the finger clearly means it. */
export function tabScroll(last: TabScroll, { y, contentHeight = 0, layoutHeight = 0 }: ScrollPosition): TabScroll {
  if (y <= NEAR_TOP) return { y, small: false };
  if (contentHeight > 0 && layoutHeight > 0) {
    if (contentHeight <= layoutHeight + SHORT) return { y, small: false };
    // A bounce off the end goes down and straight back up, which says nothing about where the reader is going.
    const end = contentHeight - layoutHeight - NEAR_BOTTOM;
    if (y >= end) return { y: end, small: last.small };
  }
  if (last.small) {
    if (last.y - y >= UP_TRAVEL) return { y, small: false };
    return y > last.y ? { y, small: true } : last;
  }
  if (y - last.y >= DOWN_TRAVEL) return { y, small: true };
  return y < last.y ? { y, small: false } : last;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MenuPlace {
  left: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
  /** The corner the menu grows out of. */
  origin: "top left" | "top right" | "bottom left" | "bottom right";
}

const MARGIN = 12;

/** How far a menu lies from the control it came out of. */
const GAP = 8;

/**
 * A menu lies below the control it came out of, as on the PC, or above it where only that side has room for its
 * `height`. Before that is known, or where neither has the room, it takes the side with more.
 */
export function placeMenu(
  anchor: Rect | null,
  screen: { width: number; height: number },
  insets: { top: number; bottom: number },
  width: number,
  height = Infinity,
  gap = GAP,
): MenuPlace {
  const from = anchor ?? { x: screen.width / 2, y: screen.height - insets.bottom - 80, width: 0, height: 0 };
  const under = from.y + from.height + gap;
  const over = screen.height - from.y + gap;
  const roomBelow = screen.height - insets.bottom - MARGIN - under;
  const roomAbove = screen.height - insets.top - MARGIN - over;
  const down = roomBelow >= Math.min(height, roomAbove);
  const alignRight = from.x + from.width / 2 > screen.width / 2;
  const wanted = anchor ? (alignRight ? from.x + from.width - width : from.x) : from.x - width / 2;
  const left = Math.max(MARGIN, Math.min(wanted, screen.width - width - MARGIN));
  const side = alignRight ? "right" : "left";
  return down
    ? { left, top: Math.max(insets.top + MARGIN, under), maxHeight: roomBelow, origin: `top ${side}` }
    : { left, bottom: Math.max(insets.bottom + MARGIN, over), maxHeight: roomAbove, origin: `bottom ${side}` };
}

/** Accounts whose name or folder holds what was typed, by name. */
export function matchingCards(cards: readonly AlbumCard[], query: string): AlbumCard[] {
  return cards.filter((card) => isAlbumNamed(card, query)).sort((a, b) => a.folder.localeCompare(b.folder));
}

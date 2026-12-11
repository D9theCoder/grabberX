/**
 * An album opens out of its card: the cover picture travels into its tile while the album fades in around it, and
 * travels back to the card on the way out. One screen leaves a note for the other here.
 */
import type { Rect } from "@/lib/motion-core";

const FRESH_MS = 2000;

export interface Handoff {
  folder: string;
  /** The file the cover shows, which is also a tile of the album. */
  fileId: string;
  /** Where the picture is now, in the window. */
  rect: Rect;
  at: number;
}

let opening: Handoff | null = null;
let leaving: Handoff | null = null;

const fresh = (handoff: Handoff | null) => (handoff && Date.now() - handoff.at <= FRESH_MS ? handoff : null);

export function rememberOpen(folder: string, fileId: string, rect: Rect) {
  opening = { folder, fileId, rect, at: Date.now() };
}

export function takeOpen(folder: string): Handoff | null {
  const found = fresh(opening);
  opening = null;
  return found?.folder === folder ? found : null;
}

export function rememberLeave(folder: string, fileId: string, rect: Rect) {
  leaving = { folder, fileId, rect, at: Date.now() };
}

export function takeLeave(): Handoff | null {
  const found = fresh(leaving);
  leaving = null;
  return found;
}

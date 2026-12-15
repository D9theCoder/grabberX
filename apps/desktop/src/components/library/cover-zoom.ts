"use client";

import { rectOf } from "@/components/gallery/viewer-transition";
import { animate, finishedOf, flipDelta, flipTransform, isFlipNoop, SPRINGS, springCurve } from "@/lib/motion";
import type { Rect } from "@/lib/motion";

/** Every cover tile of the Library's grid: the albums, and the Favorites tile, under an id no folder can have. */
const TILES = "[data-album-id], [data-favorites-tile]";
const FAVORITES_ID = "\0favorites";

function idOf(node: HTMLElement): string {
  return node.dataset.albumId ?? FAVORITES_ID;
}

/** Where the covers were before a change of how many go across, and the one to hold in place. */
export interface CoverSnapshot {
  rects: Map<string, Rect>;
  anchor: { id: string; y: number; fraction: number } | null;
}

/**
 * Taken just before the column count changes. The tile under `point` (the pointer of a Ctrl+wheel zoom) is the one
 * that stays put; without one, the first in view at the top.
 */
export function captureCovers(list: HTMLElement | null, point?: { x: number; y: number }): CoverSnapshot | null {
  if (!list) return null;
  const box = list.getBoundingClientRect();
  const target = point ?? { x: box.left, y: Math.max(0, box.top) };
  const rects = new Map<string, Rect>();
  let anchor: CoverSnapshot["anchor"] = null;
  let nearest = Infinity;
  for (const node of list.querySelectorAll<HTMLElement>(TILES)) {
    const rect = rectOf(node);
    const id = idOf(node);
    rects.set(id, rect);
    const dx = Math.max(rect.left - target.x, 0, target.x - (rect.left + rect.width));
    const dy = Math.max(rect.top - target.y, 0, target.y - (rect.top + rect.height));
    const distance = Math.hypot(dx, dy);
    if (distance < nearest && rect.height > 0) {
      nearest = distance;
      anchor = { id, y: target.y, fraction: Math.min(1, Math.max(0, (target.y - rect.top) / rect.height)) };
    }
  }
  return { rects, anchor };
}

function tileOf(list: HTMLElement, id: string): HTMLElement | null {
  for (const node of list.querySelectorAll<HTMLElement>(TILES)) if (idOf(node) === id) return node;
  return null;
}

/**
 * Run once the new column count is laid out: scrolls the page so the held tile is where it was, then moves every
 * tile in view from where it was to where it is now, on the release spring.
 */
export function settleCovers(list: HTMLElement | null, snapshot: CoverSnapshot | null): void {
  if (!list || !snapshot) return;
  const held = snapshot.anchor && tileOf(list, snapshot.anchor.id);
  if (held && snapshot.anchor) {
    const rect = rectOf(held);
    const shift = rect.top + snapshot.anchor.fraction * rect.height - snapshot.anchor.y;
    if (Math.abs(shift) > 0.5) window.scrollTo({ top: window.scrollY + shift, behavior: "instant" });
  }
  const spring = springCurve(SPRINGS.release);
  const height = window.innerHeight;
  for (const node of list.querySelectorAll<HTMLElement>(TILES)) {
    const was = snapshot.rects.get(idOf(node));
    if (!was) continue;
    const now = rectOf(node);
    const seen = (rect: Rect) => rect.top + rect.height > 0 && rect.top < height;
    if (!seen(was) && !seen(now)) continue;
    const delta = flipDelta(was, now);
    if (isFlipNoop(delta)) continue;
    node.style.transformOrigin = "top left";
    const running = animate(node, [{ transform: flipTransform(delta) }, { transform: "translate3d(0, 0, 0) scale(1, 1)" }], spring);
    void finishedOf(running, spring.duration + 100).then(() => {
      if (node.isConnected) node.style.transformOrigin = "";
    });
  }
}

/** How many covers go across the grid now, whatever its columns are set to. */
export function coversAcross(list: HTMLElement | null): number {
  if (!list) return 0;
  return getComputedStyle(list).gridTemplateColumns.split(" ").filter(Boolean).length;
}

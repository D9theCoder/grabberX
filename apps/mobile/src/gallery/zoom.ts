// The viewer's geometry. Every function is a worklet, since gestures call them on the UI thread.
// `x` and `y` are how far the picture's middle sits from the screen's middle.

import { rubberBand } from "@grabberx/shared/lib/motion-core";

export const MAX_SCALE = 4;
const FLING_VELOCITY = 500;
const SWIPE_FRACTION = 0.33;

export interface Zoom {
  x: number;
  y: number;
  scale: number;
}

/** Keeps a zoomed picture covering the screen: no panning past its edges, none at all where it is smaller. */
export function clampPan(x: number, y: number, scale: number, aspect: number, width: number, height: number): { x: number; y: number } {
  "worklet";
  const wide = aspect > width / height;
  const fitWidth = wide ? width : height * aspect;
  const fitHeight = wide ? width / aspect : height;
  const maxX = Math.max(0, (fitWidth * scale - width) / 2);
  const maxY = Math.max(0, (fitHeight * scale - height) / 2);
  return { x: Math.min(maxX, Math.max(-maxX, x)), y: Math.min(maxY, Math.max(-maxY, y)) };
}

/** How far a zoomed picture can be panned to each side before its edge shows. */
export function panRoom(scale: number, aspect: number, width: number, height: number): { x: number; y: number } {
  "worklet";
  const far = Number.MAX_SAFE_INTEGER;
  return clampPan(far, far, scale, aspect, width, height);
}

/** Where a panned picture shows for a finger that asked for (`x`, `y`): past an edge it follows less and less. */
export function resistPan(x: number, y: number, scale: number, aspect: number, width: number, height: number): { x: number; y: number } {
  "worklet";
  const kept = clampPan(x, y, scale, aspect, width, height);
  return { x: kept.x + rubberBand(x - kept.x, width), y: kept.y + rubberBand(y - kept.y, height) };
}

/** How far ahead a released finger's speed is counted, in seconds. */
export const CARRY = 0.15;
const DISMISS_LANDING = 140;
const TURNED_BACK = -100;

/** Whether a file let go of while pulled down leaves: by where it is headed, and never while it moves back up. */
export function leavesDown(dragY: number, velocityY: number): boolean {
  "worklet";
  return velocityY > TURNED_BACK && dragY + velocityY * CARRY > DISMISS_LANDING;
}

/** Changes the scale while the point under (`focusX`, `focusY`), measured from the middle, stays put. */
export function zoomAround(current: Zoom, scale: number, focusX: number, focusY: number): Zoom {
  "worklet";
  const ratio = scale / current.scale;
  return { scale, x: focusX - (focusX - current.x) * ratio, y: focusY - (focusY - current.y) * ratio };
}

/** The middle of the fingers, measured from the screen's middle, and how many are down. */
export interface Fingers {
  x: number;
  y: number;
  count: number;
}

/**
 * One step of a pinch: the picture scales around the fingers' middle and follows it. When a finger lands or lifts
 * the middle jumps, so that step only scales. With one finger left the pinch moves nothing; the pan does.
 */
export function pinchStep(current: Zoom, scaleChange: number, before: Fingers, now: Fingers): Zoom {
  "worklet";
  if (now.count < 2) return current;
  const from = before.count === now.count ? before : now;
  // A little past both limits, to be eased back on release.
  const scale = Math.min(MAX_SCALE * 1.25, Math.max(0.7, current.scale * scaleChange));
  const zoomed = zoomAround(current, scale, from.x, from.y);
  return { scale, x: zoomed.x + now.x - from.x, y: zoomed.y + now.y - from.y };
}

export function doubleTapTarget(scale: number, focusX: number, focusY: number, aspect: number, width: number, height: number): Zoom {
  "worklet";
  const zoomed = zoomAround({ x: 0, y: 0, scale: 1 }, scale, focusX, focusY);
  const kept = clampPan(zoomed.x, zoomed.y, scale, aspect, width, height);
  return { scale, x: kept.x, y: kept.y };
}

/** Where a released swipe lands: one page along for a flick or a long drag, otherwise back. */
export function pageAfterSwipe(from: number, count: number, position: number, velocityX: number, width: number): number {
  "worklet";
  const moved = position - from;
  const flick = Math.abs(velocityX) > Math.min(FLING_VELOCITY, width * 2);
  let to = from;
  if (moved > 0 && (moved > SWIPE_FRACTION || (flick && velocityX < 0))) to = from + 1;
  else if (moved < 0 && (moved < -SWIPE_FRACTION || (flick && velocityX > 0))) to = from - 1;
  return Math.min(count - 1, Math.max(0, to));
}

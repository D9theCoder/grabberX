// The motion numbers and geometry the PC's pages and the phone app share. Free of the DOM; functions marked
// "worklet" also run on the phone's UI thread.

export const DURATION = { fast: 120, base: 250, slow: 400 } as const;

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SpringSpec {
  /** 1 settles without overshoot; lower values overshoot more. */
  damping: number;
  /** Seconds one undamped swing takes. */
  response: number;
}

export const SPRINGS = {
  // No overshoot: a picture that fills the window visibly shrinks back from even 1%.
  hero: { damping: 1, response: 0.46 },
  pop: { damping: 0.58, response: 0.34 },
  zoom: { damping: 0.86, response: 0.4 },
  sheet: { damping: 0.9, response: 0.42 },
  release: { damping: 0.9, response: 0.32 },
  /** Menus, popovers and dialogs; `--ease-spring-menu` in globals.css is the same curve. */
  menu: { damping: 0.78, response: 0.3 },
} as const satisfies Record<string, SpringSpec>;

/** The same spring as the stiffness and damping a physics simulation takes, with a mass of 1. */
export function springPhysics({ damping, response }: SpringSpec) {
  const stiffness = ((2 * Math.PI) / response) ** 2;
  return { mass: 1, stiffness, damping: (4 * Math.PI * damping) / response };
}

export function clamp(value: number, low: number, high: number): number {
  "worklet";
  return Math.min(high, Math.max(low, value));
}

/** How far a drag of `offset` shows when the edge resists: it never passes `dimension` and slows as it goes. */
export function rubberBand(offset: number, dimension: number, stiffness = 0.55): number {
  "worklet";
  if (dimension <= 0) return 0;
  const distance = Math.abs(offset);
  const shown = (1 - 1 / ((distance * stiffness) / dimension + 1)) * dimension;
  return offset < 0 ? -shown : shown;
}

/** Time a settle takes at the release speed (px per ms), so a fast flick finishes fast and a slow drag is not hurried. */
export function settleDuration(distance: number, velocity: number, min = 180, max = 380): number {
  "worklet";
  const speed = Math.abs(velocity);
  if (speed < 0.01) return max;
  return Math.min(max, Math.max(min, Math.abs(distance) / speed));
}

export function containRect(box: Rect, aspect: number): Rect {
  "worklet";
  if (!(aspect > 0) || box.width <= 0 || box.height <= 0) return box;
  const width = Math.min(box.width, box.height * aspect);
  const height = width / aspect;
  return { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, width, height };
}

// The motion numbers and geometry the PC's pages and the phone app share. Free of the DOM; functions marked
// "worklet" also run on the phone's UI thread. A length of time, a curve or a spring of either app is written here and
// nowhere else (motion-table.test.ts in the PC app).

/** How long what moves by itself takes, in milliseconds. */
export const DURATION = {
  /** What answers a finger or a pointer: a press, a hover, a color, a small fade. */
  press: 120,
  /** Menus, tips, bars and whatever changes in its place. */
  menu: 150,
  /** Dialogs, panels, and pages that fade. */
  dialog: 220,
  /** Everything that leaves. Nobody waits for it. */
  exit: 110,
  /** A bar that follows work which reports in steps. */
  progress: 400,
} as const;

/** One way of something that swings to and fro while it waits. */
export const SWING_MS = 700;

/** The curve of all of these, as `cubic-bezier` takes it: fast at once, then a long landing. */
export const EASE_OUT = [0.23, 1, 0.32, 1] as const;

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
  // Less than 0.1 % past its end: a picture that fills the window visibly shrinks back from even 1 %.
  hero: { damping: 0.92, response: 0.24 },
  pop: { damping: 0.58, response: 0.34 },
  zoom: { damping: 0.86, response: 0.4 },
  sheet: { damping: 0.92, response: 0.24 },
  release: { damping: 0.9, response: 0.32 },
  /** The lists of the Liquid Glass look; `--ease-spring-menu` in globals.css is the same curve. */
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

export function containRect(box: Rect, aspect: number): Rect {
  "worklet";
  if (!(aspect > 0) || box.width <= 0 || box.height <= 0) return box;
  const width = Math.min(box.width, box.height * aspect);
  const height = width / aspect;
  return { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, width, height };
}

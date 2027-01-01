/**
 * How a menu swells out of its control, holds on to it by a neck and lets go, and closes by the same motion played backwards: the PC's
 * GlassSelect (GOOEY and QUICK in engine.ts, `measure` in glass-popup.tsx), in its own numbers. Lengths are in dp.
 */
import type { Rect } from "./look";

/** `sideOffset` of the PC's select. The neck is made to reach this far. */
export const SWELL_GAP = 12;

const GOOEY = {
  openSpeed: 11,
  /** The menu lets go of the control once it is this far open, and the neck then thins this fast. */
  detachAt: 0.1,
  snapSpeed: 5.6,
  attachSpeed: 28,
  letGoSpeed: 16,
  softness: 50,
  pull: 11,
  sag: 6,
  smallSoftness: 14,
  smallNeck: 0.6,
  smallNeckWide: 1.2,
  /**
   * How far open it is when its first row shows, and the seconds between two rows and for each. Closer than the PC's (0.06 and 0.22):
   * a finger is on its way to a row already, and the last ones of a long menu could be read only after almost a second.
   */
  rowsAt: 0.85,
  rowsGap: 0.02,
  rowsFade: 0.18,
  /** Rows after this one come with it. */
  lastRow: 7,
} as const;

/** How far through the opening the edge by the control has crossed the gap. */
const NEAR_EDGE = 0.3;
/** Seconds of its opening that a menu plays in one second. */
const PACE = { default: { open: 1, close: 26 / 11 }, quick: { open: 2.12, close: (1.12 * 26) / 11 } } as const;
/** Closing, the rows are gone this long after it began, ahead of the glass. */
const ROWS_OUT = 0.07;
const STEP = 1 / 240;

/** One opening, worked out ahead: the way back is the same numbers from the end. A row of each per STEP. */
export interface Swell {
  open: number[];
  bridge: number[];
  rows: number[];
  /** Seconds it takes, and the moment from which the PC calls it settled (`rested` in glass-popup.tsx): closing begins there. */
  length: number;
  settled: number;
}

export interface SwellShape {
  x: number;
  y: number;
  width: number;
  height: number;
  corner: number;
  neckWidth: number;
  neckSoft: number;
  /** 0 to 1: how far it stands out of the control. Its shadow comes with it. */
  emerged: number;
  /** How the control gives: moved towards the menu, narrower and taller. */
  sag: number;
  squeezeX: number;
  squeezeY: number;
}

const clamp = (value: number, from = 0, to = 1) => {
  "worklet";
  return Math.min(to, Math.max(from, value));
};
const mix = (from: number, to: number, share: number) => {
  "worklet";
  return from + (to - from) * share;
};
const smooth = (from: number, to: number, value: number) => {
  "worklet";
  const t = clamp((value - from) / (to - from));
  return t * t * (3 - 2 * t);
};

/** 1 for a control no wider than twice its height, 0 from 2.4 times: a neck there is as wide as the whole control. */
export function smallness(control: { width: number; height: number }): number {
  "worklet";
  return 1 - smooth(2, 2.4, control.width / Math.max(control.height, 1));
}

/** The menu's glass `open` of the way out of `control`, held by a neck of strength `bridge`. `x` and `y` are its middle in the window. */
export function swellShape(open: number, bridge: number, control: Rect, menu: Rect, radius: number): SwellShape {
  "worklet";
  const down = menu.y + menu.height / 2 >= control.y + control.height / 2 ? 1 : -1;
  const edge = down > 0 ? control.y + control.height : control.y;
  const near = mix(edge - down * 6, (down > 0 ? menu.y : menu.y + menu.height) - down * GOOEY.pull * bridge, smooth(0, NEAR_EDGE, open));
  const far = mix(edge - down, down > 0 ? menu.y + menu.height : menu.y, open);
  const halfX = mix(control.width * 0.3, menu.width / 2, open);
  const halfY = Math.max(Math.abs(far - near) / 2, 0.5);
  const out = down * (far - edge);
  const small = smallness(control);
  const hold = bridge * smooth(0, 0.6, open);
  return {
    x: mix(control.x + control.width / 2, menu.x + menu.width / 2, open),
    y: (near + far) / 2,
    width: 2 * halfX,
    height: 2 * halfY,
    corner: Math.min(mix(radius, radius * 1.8, bridge), halfX, halfY),
    neckWidth: Math.max(control.width * mix(0.2, 0.6, bridge), small * control.height * mix(GOOEY.smallNeck, GOOEY.smallNeckWide, bridge)),
    neckSoft: mix(GOOEY.softness, GOOEY.smallSoftness, small) * bridge * smooth(0, 90, out),
    emerged: smooth(0, 48, out),
    sag: down * GOOEY.sag * hold,
    squeezeX: 1 - (3 * hold) / Math.max(control.width, 1),
    squeezeY: 1 + (2 * hold) / Math.max(control.height, 1),
  };
}

/** Moves `spring` a step towards `goal` without a bounce. */
function settle(spring: { x: number; v: number }, goal: number, speed: number) {
  const d = spring.x - goal;
  const b = spring.v + speed * d;
  const e = Math.exp(-speed * STEP);
  spring.x = goal + (d + b * STEP) * e;
  spring.v = (spring.v - speed * b * STEP) * e;
}

/** `necked`: the control is glass, which the menu's can hold on to. A painted one lets the menu out as it is. */
export function swellOf(control: Rect, menu: Rect, radius: number, rows: number, necked: boolean): Swell {
  const swell: Swell = { open: [0], bridge: [0], rows: [0], length: 0, settled: 0 };
  const open = { x: 0, v: 0 };
  const bridge = { x: 0, v: 0 };
  const lastRow = Math.min(rows, GOOEY.lastRow) * GOOEY.rowsGap + GOOEY.rowsFade;
  let shown = 0;
  let joined = false;
  let snapped = false;
  while (open.x < 1 || bridge.x > 0 || shown < lastRow) {
    settle(open, 1, GOOEY.openSpeed);
    const attached = open.x < GOOEY.detachAt;
    if (necked) settle(bridge, attached ? 1 : 0, attached ? GOOEY.attachSpeed : snapped ? GOOEY.letGoSpeed : GOOEY.snapSpeed);
    // Less than a hundredth of a dp from rest.
    if (1 - open.x < 2e-5) open.x = 1;
    if (!attached && bridge.x < 2e-4) bridge.x = 0;
    if (open.x > GOOEY.rowsAt) shown += STEP;

    const shape = swellShape(open.x, bridge.x, control, menu, radius);
    const down = Math.sign(shape.y - control.y - control.height / 2) || 1;
    const gap = down * (shape.y - control.y - control.height / 2 - shape.sag) - shape.height / 2 - (control.height * shape.squeezeY) / 2;
    const holds = shape.neckSoft > 2 * Math.max(gap, 0);
    if (joined && !holds) snapped = true;
    joined = holds;

    swell.open.push(open.x);
    swell.bridge.push(bridge.x);
    swell.rows.push(shown);
    swell.length += STEP;
    if (swell.settled === 0 && open.x >= 0.995 && bridge.x <= 0.02 && shown >= lastRow) swell.settled = swell.length;
  }
  if (swell.settled === 0) swell.settled = swell.length;
  return swell;
}

/** One of the rows of numbers in a Swell, `at` seconds into the opening. */
export function swellAt(values: number[], at: number): number {
  "worklet";
  const place = clamp(at / STEP, 0, values.length - 1);
  const before = Math.floor(place);
  const after = Math.min(before + 1, values.length - 1);
  return mix(values[before]!, values[after]!, place - before);
}

/** How far in a row is, 0 to 1, once `shown` seconds have passed since the first began. */
export function rowIn(shown: number, place: number): number {
  "worklet";
  return clamp((shown - Math.min(place, GOOEY.lastRow) * GOOEY.rowsGap) / GOOEY.rowsFade);
}

export type SwellTempo = keyof typeof PACE;

/** Milliseconds from `at` seconds to the end of the opening, or back to its start, and for the rows to go. */
export const openingTime = (swell: Swell, at: number, tempo: SwellTempo) => ((swell.length - at) * 1000) / PACE[tempo].open;
export const closingTime = (at: number, tempo: SwellTempo) => (at * 1000) / PACE[tempo].close;
export const rowsOutTime = (tempo: SwellTempo) => (ROWS_OUT * 1000) / (tempo === "quick" ? 1.12 : 1);

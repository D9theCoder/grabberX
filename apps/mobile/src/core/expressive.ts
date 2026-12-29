/**
 * Material 3 Expressive's numbers, dp, from the tokens of Compose Material 3 (`compose/material3/tokens` in AndroidX), and
 * the shapes that change with a press or a choice. docs/DESIGN.md §8.3.
 */

export interface Corners {
  topLeft: number;
  topRight: number;
  bottomRight: number;
  bottomLeft: number;
}

export const evenly = (radius: number): Corners => ({ topLeft: radius, topRight: radius, bottomRight: radius, bottomLeft: radius });

/** A button by its height: round at rest, squarer while pressed, so the finger is answered by the shape. */
export const BUTTON = {
  small: { height: 40, padding: 16, pressed: 8 },
  medium: { height: 56, padding: 24, pressed: 12 },
} as const;
export type ButtonSize = keyof typeof BUTTON;

/** Between the pieces of a connected group, a split button, a list and a menu. */
export const PIECE_GAP = 2;

/** One piece of a connected group: round where the group ends, nearly square where it meets the next, and wholly round once chosen. */
export function pieceCorners(index: number, count: number, height: number, chosen: boolean): { rest: Corners; pressed: Corners } {
  const round = height / 2;
  if (chosen) return { rest: evenly(round), pressed: evenly(round) };
  const shape = (inner: number): Corners => {
    const left = index === 0 ? round : inner;
    const right = index === count - 1 ? round : inner;
    return { topLeft: left, bottomLeft: left, topRight: right, bottomRight: right };
  };
  return { rest: shape(8), pressed: shape(4) };
}

/** The two halves of a split button. Its arrow's half turns into a circle while the menu is open. */
export function splitCorners(half: "action" | "menu", height: number, open = false): { rest: Corners; pressed: Corners } {
  const round = height / 2;
  if (half === "menu" && open) return { rest: evenly(round), pressed: evenly(round) };
  const shape = (inner: number): Corners =>
    half === "action"
      ? { topLeft: round, bottomLeft: round, topRight: inner, bottomRight: inner }
      : { topLeft: inner, bottomLeft: inner, topRight: round, bottomRight: round };
  return { rest: shape(4), pressed: shape(12) };
}

/** A row of a list or a piece of a menu: `outer` at the ends of its group, `inner` where it meets another. */
export function rowCorners(index: number, count: number, outer: number, inner: number): Corners {
  const top = index === 0 ? outer : inner;
  const bottom = index === count - 1 ? outer : inner;
  return { topLeft: top, topRight: top, bottomRight: bottom, bottomLeft: bottom };
}

/** The same shape under the finger, where no corner is less round than `least`. */
export const atLeast = (corners: Corners, least: number): Corners => ({
  topLeft: Math.max(least, corners.topLeft),
  topRight: Math.max(least, corners.topRight),
  bottomRight: Math.max(least, corners.bottomRight),
  bottomLeft: Math.max(least, corners.bottomLeft),
});

export const cornerStyle = (corners: Corners) => ({
  borderTopLeftRadius: corners.topLeft,
  borderTopRightRadius: corners.topRight,
  borderBottomRightRadius: corners.bottomRight,
  borderBottomLeftRadius: corners.bottomLeft,
});

/** Android's stiffness and damping ratio, as Reanimated takes a spring. */
export const spring = (stiffness: number, ratio: number) => ({ mass: 1, stiffness, damping: 2 * ratio * Math.sqrt(stiffness) });

/** ExpressiveMotionTokens. What moves or changes shape may go a little past its end; colour and opacity never do. */
export const SPRINGS = {
  /** Small parts: a button's corners, a switch's handle. */
  fast: spring(800, 0.6),
  /** Something of part of the screen: a menu, a dialog, a tab's pill. */
  standard: spring(380, 0.8),
  effects: spring(1600, 1),
};

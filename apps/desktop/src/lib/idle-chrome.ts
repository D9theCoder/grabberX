/** How long the viewer's controls stay after the last sign of someone there. */
export const IDLE_HIDE_MS = 3000;

/**
 * When the viewer's controls show. Every input is told to it with the time it came; `next` says when to ask again. Nothing it
 * remembers can hold the controls for good: a control under the mouse is asked again each time, never believed.
 */
export function createIdleChrome(hideAfter = IDLE_HIDE_MS) {
  let shown = true;
  let lastInput = 0;
  let pressed = false;
  let outside = false;
  let at: { x: number; y: number } | null = null;

  const seen = (now: number) => {
    shown = true;
    lastInput = now;
  };
  return {
    get shown() {
      return shown;
    },
    /** A key, a wheel or focus: someone is there, wherever the mouse is. */
    input: seen,
    /** Browsers send a move for a mouse that rests while the page changes under it. That is nobody. */
    move(x: number, y: number, now: number, held = pressed) {
      // Let go where nobody said so: in another window, or in a menu of Windows.
      if (!held) pressed = false;
      if (at && at.x === x && at.y === y && !outside) return;
      at = { x, y };
      outside = false;
      seen(now);
    },
    press(now: number) {
      pressed = true;
      seen(now);
    },
    release(now: number) {
      pressed = false;
      if (outside) shown = false;
      else lastInput = now;
    },
    /** The mouse left the window. A drag that goes on outside keeps its control until it is let go. */
    leave() {
      outside = true;
      if (!pressed) shown = false;
    },
    /** `held`: the mouse is on one of the controls now. Returns when to ask again, or null when there is nothing to wait for. */
    next(now: number, held: boolean): number | null {
      if (!shown) return null;
      if (pressed || (held && !outside)) {
        lastInput = now;
        return hideAfter;
      }
      const left = lastInput + hideAfter - now;
      if (left > 0) return left;
      shown = false;
      return null;
    },
  };
}

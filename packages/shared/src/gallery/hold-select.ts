export const HOLD_MS = 500;
/** Held this long in all, still without moving, a video tile plays a muted preview (phone). Select mode began at HOLD_MS. */
export const PREVIEW_MS = 1000;
export const HOLD_TOLERANCE = 10;
export const MOUSE_DRAG_THRESHOLD = 6;

interface ClickModifiers {
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

/** Shift, Ctrl and Meta make the press a modified click, which a held button must not turn into something else. */
export function startsHoldTimer(selecting: boolean, { shiftKey, ctrlKey, metaKey }: ClickModifiers): boolean {
  return !selecting && !shiftKey && !ctrlKey && !metaKey;
}

/** What a press that has not become a drag yet turns into after moving by (dx, dy) from where it began. */
export function decidePressMove(selecting: boolean, pointerType: string, dx: number, dy: number): "wait" | "drag" | "scroll" {
  const distance = Math.hypot(dx, dy);
  if (pointerType === "mouse" || (pointerType === "pen" && selecting)) {
    return distance > MOUSE_DRAG_THRESHOLD ? "drag" : "wait";
  }
  if (distance <= HOLD_TOLERANCE) return "wait";
  return selecting && Math.abs(dx) >= Math.abs(dy) ? "drag" : "scroll";
}

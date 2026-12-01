import { useCallback, useRef } from "react";

export const HOLD_MS = 500;
export const HOLD_TOLERANCE = 10;
export const MOUSE_DRAG_THRESHOLD = 6;

// The tile starts shrinking late, so a press that turns straight into a scroll never flinches.
const FEEDBACK_DELAY_MS = 100;
const EDGE_SCROLL = 72;
const SUPPRESS_MS = 300;

export type PressMove = "wait" | "drag" | "scroll";

export interface ClickModifiers {
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

/** Shift, Ctrl and Meta make the press a modified click, which a held button must not turn into something else. */
export function startsHoldTimer(selecting: boolean, { shiftKey, ctrlKey, metaKey }: ClickModifiers): boolean {
  return !selecting && !shiftKey && !ctrlKey && !metaKey;
}

/** What a press that has not become a drag yet turns into after moving by (dx, dy) from where it began. */
export function decidePressMove(selecting: boolean, pointerType: string, dx: number, dy: number): PressMove {
  const distance = Math.hypot(dx, dy);
  if (pointerType === "mouse" || (pointerType === "pen" && selecting)) {
    return distance > MOUSE_DRAG_THRESHOLD ? "drag" : "wait";
  }
  if (distance <= HOLD_TOLERANCE) return "wait";
  return selecting && Math.abs(dx) >= Math.abs(dy) ? "drag" : "scroll";
}

export interface HoldSelectDrag {
  /** `data-index` of the pressed tile; null only for a gap press allowed by `startOffTiles`. */
  startIndex: number | null;
  /** Client coordinates where the press began. */
  startX: number;
  startY: number;
  /** The same point in page coordinates, which stays on the pressed content if the page scrolls before the drag. */
  startPageX: number;
  startPageY: number;
  /** Client coordinates of the pointer now. */
  x: number;
  y: number;
  pointerType: string;
  /** Whether select mode was already on when the press began. */
  selecting: boolean;
  trigger: "hold" | "move";
  container: HTMLElement;
}

export interface HoldSelectOptions {
  selecting: boolean;
  /** Lets a mouse or pen drag in select mode begin between tiles, for a rectangle selection. */
  startOffTiles?: boolean;
  /** Height of a sticky bar covering the top of the window; the upper scroll edge begins below it. */
  topInset?: number;
  /** The press became a selection: turn select mode on and select what it started on. */
  onDragStart: (drag: HoldSelectDrag) => void;
  /** The pointer moved, or the page scrolled under it at an edge: map the point to tiles and select them. */
  onDragMove: (drag: HoldSelectDrag) => void;
  onDragEnd?: (drag: HoldSelectDrag) => void;
}

interface Press {
  pointerId: number;
  drag: HoldSelectDrag;
  tile: HTMLElement | null;
  target: EventTarget;
  active: boolean;
  moved: boolean;
  holdTimer: ReturnType<typeof setTimeout> | undefined;
  feedbackTimer: ReturnType<typeof setTimeout> | undefined;
  frame: number;
}

function attachHoldSelect(container: HTMLElement, options: { current: HoldSelectOptions }): () => void {
  let press: Press | null = null;
  let suppressClick = false;
  let suppressTouchMenu = false;
  let suppressTimer: ReturnType<typeof setTimeout> | undefined;

  function resetSuppression() {
    clearTimeout(suppressTimer);
    suppressClick = false;
    suppressTouchMenu = false;
  }

  function stopPending(current: Press) {
    clearTimeout(current.holdTimer);
    clearTimeout(current.feedbackTimer);
    current.tile?.removeAttribute("data-holding");
  }

  function finish() {
    const current = press;
    if (!current) return;
    press = null;
    stopPending(current);
    cancelAnimationFrame(current.frame);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerEnd);
    window.removeEventListener("pointercancel", onPointerEnd);
    window.removeEventListener("blur", finish);
    if (current.target !== container) current.target.removeEventListener("touchmove", onTouchMove);
    if (!current.active) return;
    // The click (and on some touch screens the context menu) that follows a drag or hold arrives after pointerup.
    suppressTimer = setTimeout(resetSuppression, SUPPRESS_MS);
    options.current.onDragEnd?.(current.drag);
  }

  function edgeScroll() {
    const current = press;
    if (!current) return;
    const { y } = current.drag;
    const upper = (options.current.topInset ?? 0) + EDGE_SCROLL;
    let delta = 0;
    if (y < upper) delta = -Math.ceil(Math.min(EDGE_SCROLL, upper - y) / 4);
    else if (y > window.innerHeight - EDGE_SCROLL) delta = Math.ceil((y - (window.innerHeight - EDGE_SCROLL)) / 4);
    // A hold that has not moved is not a drag yet, even on a tile near the edge.
    if (current.moved && delta !== 0) {
      window.scrollBy(0, delta);
      options.current.onDragMove(current.drag);
    }
    current.frame = requestAnimationFrame(edgeScroll);
  }

  function activate(current: Press, trigger: HoldSelectDrag["trigger"]) {
    stopPending(current);
    current.active = true;
    current.drag.trigger = trigger;
    suppressClick = true;
    suppressTouchMenu = current.drag.pointerType !== "mouse";
    try {
      container.setPointerCapture(current.pointerId);
    } catch {
      // The pointer is already gone, so there is nothing to capture.
    }
    document.getSelection()?.removeAllRanges();
    if (current.drag.pointerType !== "mouse") {
      try {
        navigator.vibrate?.(10);
      } catch {
        // Vibration is only a nicety.
      }
    }
    options.current.onDragStart(current.drag);
    current.frame = requestAnimationFrame(edgeScroll);
  }

  function onPointerDown(event: PointerEvent) {
    if (press && !event.isPrimary) {
      // A second finger means a pinch or an accident, not a hold.
      if (!press.active) finish();
      return;
    }
    finish();
    resetSuppression();
    if (event.button !== 0 || !event.isPrimary || !(event.target instanceof Element)) return;

    const { selecting, startOffTiles } = options.current;
    const tile = event.target.closest<HTMLElement>("[data-index]");
    if (!tile && !(startOffTiles && selecting && event.pointerType !== "touch")) return;

    const current: Press = {
      pointerId: event.pointerId,
      drag: {
        startIndex: tile ? Number(tile.dataset.index) : null,
        startX: event.clientX,
        startY: event.clientY,
        startPageX: event.pageX,
        startPageY: event.pageY,
        x: event.clientX,
        y: event.clientY,
        pointerType: event.pointerType,
        selecting,
        trigger: "move",
        container,
      },
      tile,
      target: event.target,
      active: false,
      moved: false,
      holdTimer: undefined,
      feedbackTimer: undefined,
      frame: 0,
    };
    press = current;

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerEnd);
    window.addEventListener("pointercancel", onPointerEnd);
    window.addEventListener("blur", finish);
    // Touch events stay on the pressed node even after a virtualized row leaves the DOM; the container misses them then.
    // A gap press targets the container itself, whose permanent listener must not be removed afterwards.
    if (current.target !== container) current.target.addEventListener("touchmove", onTouchMove, { passive: false });

    if (tile && startsHoldTimer(selecting, event)) {
      current.feedbackTimer = setTimeout(() => tile.setAttribute("data-holding", ""), FEEDBACK_DELAY_MS);
      current.holdTimer = setTimeout(() => activate(current, "hold"), HOLD_MS);
    }
  }

  function onPointerMove(event: PointerEvent) {
    const current = press;
    if (!current || event.pointerId !== current.pointerId) return;
    // The button was released somewhere that never told us.
    if (event.pointerType === "mouse" && event.buttons === 0) {
      finish();
      return;
    }
    const { drag } = current;
    drag.x = event.clientX;
    drag.y = event.clientY;
    const dx = drag.x - drag.startX;
    const dy = drag.y - drag.startY;
    if (Math.hypot(dx, dy) > MOUSE_DRAG_THRESHOLD) current.moved = true;
    if (!current.active) {
      const decision = decidePressMove(drag.selecting, drag.pointerType, dx, dy);
      if (decision === "wait") return;
      if (decision === "scroll") {
        finish();
        return;
      }
      activate(current, "move");
    }
    options.current.onDragMove(drag);
  }

  function onPointerEnd(event: PointerEvent) {
    if (press && event.pointerId === press.pointerId) finish();
  }

  // Must be registered before the touch begins, so it is always there and only acts during a drag.
  function onTouchMove(event: Event) {
    if (press?.active && event.cancelable) event.preventDefault();
  }

  function onClick(event: MouseEvent) {
    if (!suppressClick) return;
    suppressClick = false;
    event.preventDefault();
    event.stopPropagation();
  }

  // A touch long-press fires this, on Android often before the hold is over; the press carries on.
  function onContextMenu(event: MouseEvent) {
    const touching = press !== null && press.drag.pointerType !== "mouse";
    if (!touching && !suppressTouchMenu) return;
    event.preventDefault();
    event.stopPropagation();
  }

  container.addEventListener("pointerdown", onPointerDown);
  container.addEventListener("touchmove", onTouchMove, { passive: false });
  container.addEventListener("click", onClick, true);
  container.addEventListener("contextmenu", onContextMenu, true);

  return () => {
    if (press) press.active = false;
    finish();
    resetSuppression();
    container.removeEventListener("pointerdown", onPointerDown);
    container.removeEventListener("touchmove", onTouchMove);
    container.removeEventListener("click", onClick, true);
    container.removeEventListener("contextmenu", onContextMenu, true);
  };
}

/**
 * Press and hold, then drag, to select (docs/DESIGN.md §6.5). Give the returned ref to the element that holds the
 * tiles; each tile carries `data-index` and may style `data-holding` while its hold is pending. The element needs
 * `touch-action: pan-y` so a sideways drag reaches the page.
 */
export function useHoldSelect(options: HoldSelectOptions): (node: HTMLElement | null) => (() => void) | undefined {
  const latest = useRef(options);
  latest.current = options;
  return useCallback((node: HTMLElement | null) => (node ? attachHoldSelect(node, latest) : undefined), []);
}

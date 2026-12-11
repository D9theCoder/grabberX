import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import { usePanGesture } from "react-native-gesture-handler";
import { HOLD_MS, HOLD_TOLERANCE, MOUSE_DRAG_THRESHOLD } from "@/components/gallery/use-hold-select";

// The tile starts shrinking late, so a press that turns straight into a scroll never flinches.
const FEEDBACK_DELAY_MS = 100;
const EDGE = 72;
const AFTER_DRAG_MS = 300;

type PanConfig = NonNullable<Parameters<typeof usePanGesture>[0]>;
type PanEvent = { x: number; y: number };

/**
 * Press and hold, then drag, to select (docs/DESIGN.md §6.5). Browsing: hold 500 ms without moving, and moving
 * sooner scrolls. Selecting: no wait; a drag that starts sideways selects, up or down scrolls.
 * While browsing, how far the finger may stray during the hold is Android's own slop, about 8 dp.
 */
export function useSelectGesture(options: {
  selecting: boolean;
  /** Height of the list on screen, for scrolling at its edges. */
  height: () => number;
  /** How much of the top of the list something floats over. */
  topInset: number;
  /** The tile under a point of the list's visible area. */
  tileAt: (x: number, y: number) => number | null;
  onStart: (index: number) => void;
  onSweep: (index: number) => void;
  /** A hold is pending on this tile, or on none. */
  onHolding: (index: number | null) => void;
  scrollBy: (delta: number) => void;
}) {
  const latest = useRef(options);
  latest.current = options;
  const drag = useRef({ active: false, moved: false, startX: 0, startY: 0, x: 0, y: 0, frame: 0, endedAt: 0 });
  const feedback = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
  // The rules stay those the drag began under: it turns select mode on, and must not be cancelled by that.
  const mode = useRef(options.selecting);
  if (!dragging) mode.current = options.selecting;

  function sweep() {
    const index = latest.current.tileAt(drag.current.x, drag.current.y);
    if (index !== null) latest.current.onSweep(index);
  }

  function edgeScroll() {
    const { y, moved } = drag.current;
    const bottom = latest.current.height() - EDGE;
    const top = latest.current.topInset + EDGE;
    let delta = 0;
    if (y < top) delta = -Math.ceil(Math.min(EDGE, top - y) / 4);
    else if (y > bottom) delta = Math.ceil(Math.min(EDGE, y - bottom) / 4);
    // A hold that has not moved is not a drag yet, even on a tile near the edge.
    if (moved && delta !== 0) {
      latest.current.scrollBy(delta);
      sweep();
    }
    drag.current.frame = requestAnimationFrame(edgeScroll);
  }

  function stop() {
    clearTimeout(feedback.current);
    latest.current.onHolding(null);
    if (!drag.current.active) return;
    drag.current.active = false;
    drag.current.endedAt = Date.now();
    cancelAnimationFrame(drag.current.frame);
    setDragging(false);
  }

  useEffect(
    () => () => {
      clearTimeout(feedback.current);
      cancelAnimationFrame(drag.current.frame);
    },
    [],
  );

  const slop: [number, number] = [-HOLD_TOLERANCE, HOLD_TOLERANCE];
  const rules: PanConfig = mode.current ? { activeOffsetX: slop, failOffsetY: slop } : { activateAfterLongPress: HOLD_MS };
  // Built outside the call: the worklets compiler would otherwise move these callbacks to the UI thread, and it
  // can't read a config whose keys depend on the mode.
  const config: PanConfig = Object.assign(rules, {
    runOnJS: true,
    // A second finger means a pinch.
    maxPointers: 1,
    onBegin: (event: PanEvent) => {
      Object.assign(drag.current, { startX: event.x, startY: event.y, x: event.x, y: event.y, moved: false });
      if (mode.current) return;
      const { x, y } = event;
      feedback.current = setTimeout(() => latest.current.onHolding(latest.current.tileAt(x, y)), FEEDBACK_DELAY_MS);
    },
    onActivate: (event: PanEvent) => {
      clearTimeout(feedback.current);
      latest.current.onHolding(null);
      const index = latest.current.tileAt(drag.current.startX, drag.current.startY);
      if (index === null) return;
      drag.current.active = true;
      setDragging(true);
      void Haptics.selectionAsync().catch(() => {});
      latest.current.onStart(index);
      drag.current.x = event.x;
      drag.current.y = event.y;
      // A drag in select mode has already moved by the time it counts.
      if (mode.current) {
        drag.current.moved = true;
        sweep();
      }
      drag.current.frame = requestAnimationFrame(edgeScroll);
    },
    onUpdate: (event: PanEvent) => {
      if (!drag.current.active) return;
      drag.current.x = event.x;
      drag.current.y = event.y;
      if (Math.hypot(event.x - drag.current.startX, event.y - drag.current.startY) > MOUSE_DRAG_THRESHOLD) drag.current.moved = true;
      sweep();
    },
    onFinalize: stop,
  });
  const gesture = usePanGesture(config);

  return {
    gesture,
    dragging,
    /** The finger lifting after a drag must not also count as a tap. */
    justDragged: () => drag.current.active || Date.now() - drag.current.endedAt < AFTER_DRAG_MS,
  };
}

import * as Haptics from "expo-haptics";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePanGesture } from "react-native-gesture-handler";
import { useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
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
 *
 * The touch is followed on the UI thread. A finger that is only scrolling never reaches JavaScript.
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
  const [dragging, setDragging] = useState(false);
  // The rules stay those the drag began under: it turns select mode on, and must not be cancelled by that.
  const mode = useRef(options.selecting);
  if (!dragging) mode.current = options.selecting;
  const browsing = !mode.current;

  // Made once, because the UI thread holds on to what it is given. They read nothing but refs.
  const [onJs] = useState(() => {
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

    return {
      hold(x: number, y: number) {
        latest.current.onHolding(latest.current.tileAt(x, y));
      },
      start(startX: number, startY: number, x: number, y: number) {
        latest.current.onHolding(null);
        const index = latest.current.tileAt(startX, startY);
        if (index === null) return;
        Object.assign(drag.current, { active: true, moved: false, startX, startY, x, y });
        setDragging(true);
        void Haptics.selectionAsync().catch(() => {});
        latest.current.onStart(index);
        // A drag in select mode has already moved by the time it counts.
        if (mode.current) {
          drag.current.moved = true;
          sweep();
        }
        drag.current.frame = requestAnimationFrame(edgeScroll);
      },
      move(x: number, y: number) {
        if (!drag.current.active) return;
        drag.current.x = x;
        drag.current.y = y;
        if (Math.hypot(x - drag.current.startX, y - drag.current.startY) > MOUSE_DRAG_THRESHOLD) drag.current.moved = true;
        sweep();
      },
      end() {
        latest.current.onHolding(null);
        if (!drag.current.active) return;
        drag.current.active = false;
        drag.current.endedAt = Date.now();
        cancelAnimationFrame(drag.current.frame);
        setDragging(false);
      },
    };
  });

  useEffect(() => () => cancelAnimationFrame(drag.current.frame), []);

  // Goes up when a finger lands, takes hold or leaves, so a timer can tell that its touch is over.
  const touch = useSharedValue(0);
  const originX = useSharedValue(0);
  const originY = useSharedValue(0);
  /** Whether JavaScript has heard of this touch, and so has to hear that it ended. */
  const told = useSharedValue(false);

  // Built outside the call: the worklets compiler can't read a config whose keys depend on the mode, so each
  // callback says itself that it is a worklet.
  const config = useMemo(() => {
    const { hold, start, move, end } = onJs;
    const slop: [number, number] = [-HOLD_TOLERANCE, HOLD_TOLERANCE];
    const rules: PanConfig = browsing ? { activateAfterLongPress: HOLD_MS } : { activeOffsetX: slop, failOffsetY: slop };
    return Object.assign(rules, {
      // A second finger means a pinch.
      maxPointers: 1,
      onBegin: (event: PanEvent) => {
        "worklet";
        touch.value += 1;
        told.value = false;
        originX.value = event.x;
        originY.value = event.y;
        if (!browsing) return;
        const mine = touch.value;
        const { x, y } = event;
        setTimeout(() => {
          if (touch.value !== mine) return;
          told.value = true;
          scheduleOnRN(hold, x, y);
        }, FEEDBACK_DELAY_MS);
      },
      onActivate: (event: PanEvent) => {
        "worklet";
        touch.value += 1;
        told.value = true;
        scheduleOnRN(start, originX.value, originY.value, event.x, event.y);
      },
      onUpdate: (event: PanEvent) => {
        "worklet";
        scheduleOnRN(move, event.x, event.y);
      },
      onFinalize: () => {
        "worklet";
        touch.value += 1;
        if (!told.value) return;
        told.value = false;
        scheduleOnRN(end);
      },
    });
  }, [browsing, onJs, touch, originX, originY, told]);
  const gesture = usePanGesture(config);

  return {
    gesture,
    dragging,
    /** The finger lifting after a drag must not also count as a tap. */
    justDragged: () => drag.current.active || Date.now() - drag.current.endedAt < AFTER_DRAG_MS,
  };
}

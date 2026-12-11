import { useCallback, useEffect } from "react";
import {
  useExclusiveGestures,
  usePanGesture,
  usePinchGesture,
  useCompetingGestures,
  useSimultaneousGestures,
  useTapGesture,
} from "react-native-gesture-handler";
import { useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { clampPan, doubleTapTarget, MAX_SCALE, pageAfterSwipe, zoomAround } from "./zoom";

const DOUBLE_TAP_SCALE = 2.5;
const SPRING = { damping: 32, stiffness: 320, mass: 1, overshootClamping: true };

type Mode = "idle" | "page" | "dismiss" | "zoom";

export interface ViewerMotion {
  gesture: ReturnType<typeof useCompetingGestures>;
  /** Which page is in the middle, as a fraction while swiping. */
  pager: SharedValue<number>;
  /** The page that zoom and swipe-down apply to. */
  active: SharedValue<number>;
  x: SharedValue<number>;
  y: SharedValue<number>;
  scale: SharedValue<number>;
  dragY: SharedValue<number>;
  /** 0 at rest, 1 when the file has been pulled all the way down. */
  pulled: SharedValue<number>;
  /** Fades the viewer in and out. */
  shown: SharedValue<number>;
  /** Fades out, then closes. */
  dismiss: () => void;
}

/** Everything the finger moves, computed on the UI thread; React only hears about a new page, a tap or a close. */
export function useViewerGestures({
  count,
  startIndex,
  size,
  aspect,
  onIndex,
  onTap,
  onClose,
}: {
  count: number;
  startIndex: number;
  size: { width: number; height: number };
  /** Width over height of the active file, which decides how far it can be panned. */
  aspect: number;
  onIndex: (index: number) => void;
  onTap: () => void;
  onClose: () => void;
}): ViewerMotion {
  const pager = useSharedValue(startIndex);
  const active = useSharedValue(startIndex);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const scale = useSharedValue(1);
  const dragY = useSharedValue(0);
  const pulled = useSharedValue(0);
  const shown = useSharedValue(0);
  const mode = useSharedValue<Mode>("idle");
  const pagerStart = useSharedValue(startIndex);
  const pinching = useSharedValue(false);
  // Where the finger went down.
  const downX = useSharedValue(0);
  const downY = useSharedValue(0);
  const { width, height } = size;
  const stride = width + 16;

  useEffect(() => {
    shown.value = withTiming(1, { duration: 160 });
  }, [shown]);

  const dismiss = useCallback(() => {
    shown.value = withTiming(0, { duration: 160 }, (finished) => {
      "worklet";
      if (finished) scheduleOnRN(onClose);
    });
  }, [shown, onClose]);

  const pan = usePanGesture({
    minDistance: 8,
    averageTouches: true,
    onBegin: (event) => {
      downX.value = event.absoluteX;
      downY.value = event.absoluteY;
    },
    onActivate: (event) => {
      pagerStart.value = pager.value;
      // The event's own translation starts again at zero here, so it can't tell which way the finger went.
      const movedX = event.absoluteX - downX.value;
      const movedY = event.absoluteY - downY.value;
      const sideways = Math.abs(movedX) > Math.abs(movedY);
      if (pinching.value) {
        mode.value = "zoom";
      } else if (scale.value > 1.01) {
        // A zoomed picture already at its edge hands a further sideways swipe to the pager.
        const edge = clampPan(Number.MAX_SAFE_INTEGER, 0, scale.value, aspect, width, height).x;
        const outward = (movedX > 0 && x.value >= edge - 1) || (movedX < 0 && x.value <= 1 - edge);
        mode.value = sideways && outward ? "page" : "zoom";
      } else if (sideways) {
        mode.value = "page";
      } else {
        mode.value = movedY > 0 ? "dismiss" : "idle";
      }
    },
    onUpdate: (event) => {
      if (mode.value === "zoom") {
        if (pinching.value) {
          x.value += event.changeX;
          y.value += event.changeY;
        } else {
          const next = clampPan(x.value + event.changeX, y.value + event.changeY, scale.value, aspect, width, height);
          x.value = next.x;
          y.value = next.y;
        }
      } else if (mode.value === "page") {
        let next = pagerStart.value - event.translationX / stride;
        // Past the first or last file the page follows at a third of the finger.
        if (next < 0) next /= 3;
        else if (next > count - 1) next = count - 1 + (next - (count - 1)) / 3;
        pager.value = next;
      } else if (mode.value === "dismiss") {
        dragY.value = Math.max(0, event.translationY);
        x.value = event.translationX * 0.6;
        pulled.value = Math.min(1, dragY.value / (height * 0.7));
      }
    },
    onDeactivate: (event) => {
      if (mode.value === "page") {
        const from = active.value;
        const to = pageAfterSwipe(from, count, pager.value, event.velocityX, width);
        pager.value = withSpring(to, { ...SPRING, velocity: -event.velocityX / stride });
        if (to !== from) {
          active.value = to;
          scale.value = 1;
          x.value = 0;
          y.value = 0;
          scheduleOnRN(onIndex, to);
        }
      } else if (mode.value === "dismiss") {
        if (!event.canceled && (dragY.value > 120 || event.velocityY > 900)) {
          dragY.value = withTiming(height * 0.6, { duration: 180 });
          shown.value = withTiming(0, { duration: 180 }, (finished) => {
            "worklet";
            if (finished) scheduleOnRN(onClose);
          });
        } else {
          dragY.value = withSpring(0, SPRING);
          pulled.value = withSpring(0, SPRING);
          x.value = withSpring(0, SPRING);
        }
      }
      mode.value = "idle";
    },
  });

  const pinch = usePinchGesture({
    onActivate: () => {
      pinching.value = true;
      // The first finger may have started a swipe before the second one landed: the pinch takes over.
      if (mode.value === "page") {
        pager.value = withSpring(active.value, SPRING);
      } else if (mode.value === "dismiss") {
        dragY.value = withSpring(0, SPRING);
        pulled.value = withSpring(0, SPRING);
      }
      if (mode.value !== "idle") mode.value = "zoom";
    },
    onUpdate: (event) => {
      const next = zoomAround(
        { x: x.value, y: y.value, scale: scale.value },
        Math.min(MAX_SCALE * 1.25, Math.max(0.7, scale.value * event.scaleChange)),
        event.focalX - width / 2,
        event.focalY - height / 2,
      );
      x.value = next.x;
      y.value = next.y;
      scale.value = next.scale;
    },
    onDeactivate: () => {
      pinching.value = false;
      const settled = Math.min(MAX_SCALE, Math.max(1, scale.value));
      const next = clampPan(x.value, y.value, settled, aspect, width, height);
      scale.value = withSpring(settled, SPRING);
      x.value = withSpring(next.x, SPRING);
      y.value = withSpring(next.y, SPRING);
    },
  });

  const doubleTap = useTapGesture({
    numberOfTaps: 2,
    maxDelay: 250,
    onDeactivate: (event) => {
      if (event.canceled) return;
      const next =
        scale.value > 1.01
          ? { x: 0, y: 0, scale: 1 }
          : doubleTapTarget(DOUBLE_TAP_SCALE, event.x - width / 2, event.y - height / 2, aspect, width, height);
      scale.value = withSpring(next.scale, SPRING);
      x.value = withSpring(next.x, SPRING);
      y.value = withSpring(next.y, SPRING);
    },
  });

  const tap = useTapGesture({
    onDeactivate: (event) => {
      if (!event.canceled) scheduleOnRN(onTap);
    },
  });

  const moving = useSimultaneousGestures(pan, pinch);
  const taps = useExclusiveGestures(doubleTap, tap);
  const gesture = useCompetingGestures(moving, taps);

  return { gesture, pager, active, x, y, scale, dragY, pulled, shown, dismiss };
}

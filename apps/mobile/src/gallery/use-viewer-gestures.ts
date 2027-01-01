import {
  useExclusiveGestures,
  usePanGesture,
  usePinchGesture,
  useCompetingGestures,
  useSimultaneousGestures,
  useTapGesture,
} from "react-native-gesture-handler";
import { cancelAnimation, useSharedValue, withDecay, withSpring } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { rubberBand } from "@grabberx/shared/lib/motion-core";
import { SPRING } from "../ui/motion";
import { clampPan, doubleTapTarget, leavesDown, MAX_SCALE, pageAfterSwipe, panRoom, pinchStep, resistPan } from "./zoom";
import type { Fingers } from "./zoom";

const DOUBLE_TAP_SCALE = 2.5;
const PAGE_GAP = 16;
const VERTICAL_SWIPE = 60;
/** Slower than this a released picture has no way left to glide, in px a second. */
const GLIDE_FROM = 50;
export const DISMISS_SHRINK = 0.2;
const SETTLE = { damping: 32, stiffness: 320, mass: 1, overshootClamping: true };

type Mode = "idle" | "page" | "dismiss" | "up" | "zoom";

export interface ViewerMotion {
  gesture: ReturnType<typeof useCompetingGestures>;
  /** Which page is in the middle, as a fraction while swiping. */
  pager: SharedValue<number>;
  /** The page that zoom and swipe-down apply to. */
  active: SharedValue<number>;
  x: SharedValue<number>;
  y: SharedValue<number>;
  scale: SharedValue<number>;
  dragX: SharedValue<number>;
  dragY: SharedValue<number>;
  /** 0 at rest, 1 when the file has been pulled all the way down. */
  pulled: SharedValue<number>;
  /** Moves to a page without a swipe, as the filmstrip does. */
  show: (index: number) => void;
  /** Puts a file that was being dragged away back in place. */
  restore: () => void;
  /** Takes the zoom back out, as when the screen turns. */
  unzoom: () => void;
}

/**
 * Everything the finger moves, computed on the UI thread. React hears nothing while a finger is moving the
 * picture: only about a new page, a tap, a finished swipe, or a zoom that has come to rest.
 */
export function useViewerGestures({
  count,
  startIndex,
  size,
  aspect,
  video,
  onIndex,
  onTap,
  onSkip,
  onToggle,
  onDismiss,
  onSwipeUp,
  onZoomSettled,
}: {
  count: number;
  startIndex: number;
  size: { width: number; height: number };
  /** Width over height of the active file, which decides how far it can be panned. */
  aspect: number;
  /** A double tap on a video skips at the sides and plays or pauses in the middle, instead of zooming. */
  video: boolean;
  onIndex: (index: number) => void;
  onTap: () => void;
  onSkip: (direction: -1 | 1) => void;
  onToggle: () => void;
  /** The file was pulled or thrown down, and left the finger at this speed in px a second. */
  onDismiss: (velocityX: number, velocityY: number) => void;
  onSwipeUp: () => void;
  /** A pinch or double tap has come to rest at this scale. */
  onZoomSettled: (scale: number) => void;
}): ViewerMotion {
  const pager = useSharedValue(startIndex);
  const active = useSharedValue(startIndex);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const scale = useSharedValue(1);
  const dragX = useSharedValue(0);
  const dragY = useSharedValue(0);
  const pulled = useSharedValue(0);
  const mode = useSharedValue<Mode>("idle");
  const pagerStart = useSharedValue(startIndex);
  const pinching = useSharedValue(false);
  // Where the pinch's fingers were a frame ago.
  const fingers = useSharedValue<Fingers>({ x: 0, y: 0, count: 0 });
  // Where the finger went down.
  const downX = useSharedValue(0);
  const downY = useSharedValue(0);
  const { width, height } = size;
  const stride = width + PAGE_GAP;

  // What the finger asked for, which past an edge is more than what shows, and whether it is being followed now.
  const askedX = useSharedValue(0);
  const askedY = useSharedValue(0);
  const following = useSharedValue(false);
  /** A thrown picture is still on its way: a finger put down holds it where it is. */
  const gliding = useSharedValue(false);

  const settleBack = (velocityX = 0, velocityY = 0) => {
    "worklet";
    dragX.value = withSpring(0, { ...SPRING.release, velocity: velocityX });
    dragY.value = withSpring(0, { ...SPRING.release, velocity: velocityY });
    pulled.value = withSpring(0, { ...SPRING.release, velocity: velocityY / (height * 0.5) });
  };

  /** A zoomed picture that was let go of runs on with the finger's speed, and comes back from past an edge. */
  const glide = (velocityX: number, velocityY: number) => {
    "worklet";
    const settled = Math.min(MAX_SCALE, Math.max(1, scale.value));
    const room = panRoom(settled, aspect, width, height);
    const run = (at: number, limit: number, velocity: number) =>
      limit > 0 && Math.abs(at) <= limit && Math.abs(velocity) > GLIDE_FROM
        ? withDecay({ velocity, clamp: [-limit, limit], rubberBandEffect: true, rubberBandFactor: 0.6 })
        : withSpring(Math.min(limit, Math.max(-limit, at)), { ...SPRING.release, velocity });
    gliding.value = true;
    x.value = run(x.value, room.x, velocityX);
    y.value = run(y.value, room.y, velocityY);
  };

  const pan = usePanGesture({
    minDistance: 8,
    averageTouches: true,
    onBegin: (event) => {
      downX.value = event.absoluteX;
      downY.value = event.absoluteY;
      if (gliding.value) {
        cancelAnimation(x);
        cancelAnimation(y);
      }
    },
    // A finger that only held a gliding picture and lifted again: it stays, unless it was past its edge.
    onFinalize: () => {
      if (gliding.value && !following.value && mode.value === "idle" && !pinching.value) glide(0, 0);
      following.value = false;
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
        mode.value = movedY > 0 ? "dismiss" : "up";
      }
    },
    onUpdate: (event) => {
      if (mode.value === "zoom") {
        if (pinching.value) {
          following.value = false;
          // With two fingers down the pinch moves the picture; adding the pan's movement would move it twice.
          if (event.numberOfPointers >= 2) return;
          x.value += event.changeX;
          y.value += event.changeY;
        } else {
          if (!following.value) {
            following.value = true;
            askedX.value = x.value;
            askedY.value = y.value;
          }
          askedX.value += event.changeX;
          askedY.value += event.changeY;
          const next = resistPan(askedX.value, askedY.value, scale.value, aspect, width, height);
          x.value = next.x;
          y.value = next.y;
        }
      } else if (mode.value === "page") {
        let next = pagerStart.value - event.translationX / stride;
        // Both ends resist more the further they are pulled.
        if (next < 0) next = rubberBand(next * stride, width) / stride;
        else if (next > count - 1) next = count - 1 + rubberBand((next - (count - 1)) * stride, width) / stride;
        pager.value = next;
      } else if (mode.value === "dismiss") {
        dragX.value = event.translationX;
        dragY.value = Math.max(0, event.translationY);
        pulled.value = Math.min(1, dragY.value / (height * 0.5));
      } else if (mode.value === "up") {
        dragY.value = -rubberBand(Math.max(0, -event.translationY), 120);
      }
    },
    onDeactivate: (event) => {
      if (mode.value === "page") {
        const from = active.value;
        const to = event.canceled ? from : pageAfterSwipe(from, count, pager.value, event.velocityX, width);
        pager.value = withSpring(to, { ...SETTLE, velocity: -event.velocityX / stride });
        if (to !== from) {
          active.value = to;
          gliding.value = false;
          scale.value = 1;
          x.value = 0;
          y.value = 0;
          scheduleOnRN(onIndex, to);
        }
      } else if (mode.value === "dismiss") {
        if (!event.canceled && leavesDown(dragY.value, event.velocityY)) scheduleOnRN(onDismiss, event.velocityX, event.velocityY);
        else settleBack(event.velocityX, event.velocityY);
      } else if (mode.value === "up") {
        if (!event.canceled && event.translationY <= -VERTICAL_SWIPE) scheduleOnRN(onSwipeUp);
        settleBack(0, event.velocityY);
      } else if (mode.value === "zoom" && !pinching.value) {
        glide(event.canceled ? 0 : event.velocityX, event.canceled ? 0 : event.velocityY);
      }
      mode.value = "idle";
    },
  });

  const zoomTo = (next: { x: number; y: number; scale: number }, spring: typeof SPRING.zoom) => {
    "worklet";
    gliding.value = false;
    scale.value = withSpring(next.scale, spring, (done) => {
      "worklet";
      if (done) scheduleOnRN(onZoomSettled, next.scale);
    });
    x.value = withSpring(next.x, spring);
    y.value = withSpring(next.y, spring);
  };

  const pinch = usePinchGesture({
    onActivate: (event) => {
      pinching.value = true;
      gliding.value = false;
      cancelAnimation(x);
      cancelAnimation(y);
      fingers.value = { x: event.focalX - width / 2, y: event.focalY - height / 2, count: event.numberOfPointers };
      // The first finger may have started a swipe before the second one landed: the pinch takes over.
      if (mode.value === "page") pager.value = withSpring(active.value, SETTLE);
      else if (mode.value === "dismiss" || mode.value === "up") settleBack();
      if (mode.value !== "idle") mode.value = "zoom";
    },
    // Videos zoom too, playing or paused, in and out of full screen: only their double tap is their own.
    onUpdate: (event) => {
      const now = { x: event.focalX - width / 2, y: event.focalY - height / 2, count: event.numberOfPointers };
      const next = pinchStep({ x: x.value, y: y.value, scale: scale.value }, event.scaleChange, fingers.value, now);
      fingers.value = now;
      x.value = next.x;
      y.value = next.y;
      scale.value = next.scale;
    },
    onDeactivate: () => {
      pinching.value = false;
      const settled = Math.min(MAX_SCALE, Math.max(1, scale.value));
      const kept = clampPan(x.value, y.value, settled, aspect, width, height);
      zoomTo({ ...kept, scale: settled }, SPRING.release);
    },
  });

  const doubleTap = useTapGesture({
    numberOfTaps: 2,
    maxDelay: 250,
    onDeactivate: (event) => {
      if (event.canceled) return;
      if (video) {
        if (event.x < width / 3) scheduleOnRN(onSkip, -1);
        else if (event.x > (width * 2) / 3) scheduleOnRN(onSkip, 1);
        else scheduleOnRN(onToggle);
        return;
      }
      zoomTo(
        scale.value > 1.01
          ? { x: 0, y: 0, scale: 1 }
          : doubleTapTarget(DOUBLE_TAP_SCALE, event.x - width / 2, event.y - height / 2, aspect, width, height),
        SPRING.zoom,
      );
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

  const show = (index: number) => {
    gliding.value = false;
    active.value = index;
    pager.value = index;
    scale.value = 1;
    x.value = 0;
    y.value = 0;
  };
  const unzoom = () => {
    if (scale.value === 1 && x.value === 0 && y.value === 0) return;
    zoomTo({ x: 0, y: 0, scale: 1 }, SPRING.zoom);
  };

  return { gesture, pager, active, x, y, scale, dragX, dragY, pulled, show, restore: () => settleBack(), unzoom };
}

/**
 * Android's fade through (Material motion, m3.material.io/styles/motion/transitions): what is there fades out
 * quickly, and what replaces it fades in while it grows the last bit to its size. It moves one view's opacity and
 * scale on the UI thread and nothing else, so it costs next to nothing on a slow phone.
 */
import { useCallback, useMemo } from "react";
import { Easing, ReduceMotion, cancelAnimation, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useLook } from "../ui/look";

const OUT = { duration: 90, easing: Easing.bezier(0.4, 0, 1, 1), reduceMotion: ReduceMotion.System };
const IN = { duration: 210, easing: Easing.bezier(0, 0, 0.2, 1), reduceMotion: ReduceMotion.System };
const INSTANT = { duration: 0 };
/** The size what comes in starts from. */
const ENTER_SCALE = 0.92;

export function useFadeThrough() {
  const { still } = useLook();
  const opacity = useSharedValue(1);
  const scale = useSharedValue(1);
  /** From the start of a fade out until its fade in is over: a pinch takes no other step meanwhile. */
  const busy = useSharedValue(false);

  /** Fades out, then calls `swap` (on the JS thread) to put what comes in in place, unseen. */
  const out = useCallback(
    (swap: () => void) => {
      busy.value = true;
      cancelAnimation(scale);
      opacity.value = withTiming(0, still ? INSTANT : OUT, (finished) => {
        "worklet";
        if (finished) scheduleOnRN(swap);
      });
    },
    [busy, opacity, scale, still],
  );

  /** Shows what came in. */
  const fadeIn = useCallback(() => {
    const timing = still ? INSTANT : IN;
    scale.value = still ? 1 : ENTER_SCALE;
    scale.value = withTiming(1, timing);
    opacity.value = withTiming(1, timing, () => {
      "worklet";
      busy.value = false;
    });
  }, [busy, opacity, scale, still]);

  /** Shown at once, whatever was under way. */
  const reset = useCallback(() => {
    cancelAnimation(opacity);
    cancelAnimation(scale);
    opacity.value = 1;
    scale.value = 1;
    busy.value = false;
  }, [busy, opacity, scale]);

  return useMemo(() => ({ opacity, scale, busy, out, fadeIn, reset }), [opacity, scale, busy, out, fadeIn, reset]);
}

export type FadeThrough = ReturnType<typeof useFadeThrough>;

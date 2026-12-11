import { useEffect, useRef } from "react";
import type { ReactNode, Ref } from "react";
import { Pressable } from "react-native";
import type { PressableProps, StyleProp, ViewInstance, ViewStyle } from "react-native";
import Animated, { Easing, ReduceMotion, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { DURATION, SPRINGS, springPhysics } from "@/lib/motion-core";

/**
 * A picture on its way between a tile and the viewer. Someone is waiting for it, so it has no bounce and stops once
 * what is left to travel can't be seen, instead of creeping for another half second as the default threshold does.
 */
const flying = (response: number) => ({
  ...springPhysics({ damping: 0.92, response }),
  overshootClamping: true,
  energyThreshold: 2e-5,
  reduceMotion: ReduceMotion.System,
});

/** The PC's springs (`src/lib/motion-core.ts`). Reanimated finishes them at once when the phone has animations off. */
export const SPRING = {
  open: flying(0.24),
  close: flying(0.28),
  /** A grid's tiles settling into the size the pinch let go at. */
  pinch: { ...springPhysics({ damping: 1, response: 0.28 }), overshootClamping: true, energyThreshold: 2e-5, reduceMotion: ReduceMotion.System },
  pop: { ...springPhysics(SPRINGS.pop), reduceMotion: ReduceMotion.System },
  zoom: { ...springPhysics(SPRINGS.zoom), reduceMotion: ReduceMotion.System },
  sheet: { ...springPhysics(SPRINGS.sheet), reduceMotion: ReduceMotion.System },
  release: { ...springPhysics(SPRINGS.release), reduceMotion: ReduceMotion.System },
  menu: { ...springPhysics(SPRINGS.menu), reduceMotion: ReduceMotion.System },
  /** The floating tab bar, which answers a scroll and so must settle without a bounce. */
  bar: { ...springPhysics({ damping: 1, response: 0.3 }), overshootClamping: true, reduceMotion: ReduceMotion.System },
};

export const EASE_OUT = Easing.bezier(0.22, 1, 0.36, 1);

export const FAST = { duration: DURATION.fast, easing: Easing.linear };
export const BASE = { duration: DURATION.base, easing: EASE_OUT };

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** A button that shrinks a little under the finger, as the PC's `active:scale-[0.97]`. */
export function PressScale({
  to = 0.97,
  dim,
  style,
  children,
  onPressIn,
  onPressOut,
  ...props
}: Omit<PressableProps, "style" | "children"> & {
  to?: number;
  dim?: number;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
  ref?: Ref<ViewInstance>;
}) {
  const pressed = useSharedValue(0);
  const shrink = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - (1 - to) * pressed.value }],
    ...(dim === undefined ? null : { opacity: 1 - (1 - dim) * pressed.value }),
  }));
  return (
    <AnimatedPressable
      {...props}
      onPressIn={(event) => {
        pressed.value = withTiming(1, FAST);
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        pressed.value = withTiming(0, FAST);
        onPressOut?.(event);
      }}
      style={[style, shrink]}
    >
      {children}
    </AnimatedPressable>
  );
}

/** Grows in with a bounce each time `on` turns true while on screen, as the PC's check marks and stars do. */
export function Pop({ on, style, children }: { on: boolean; style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const scale = useSharedValue(1);
  const was = useRef(on);
  useEffect(() => {
    if (on && !was.current) {
      scale.value = 0.6;
      scale.value = withSpring(1, SPRING.pop);
    }
    was.current = on;
  }, [on, scale]);
  const popping = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return <Animated.View style={[style, popping]}>{children}</Animated.View>;
}

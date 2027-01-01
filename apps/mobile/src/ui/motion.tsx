import { useEffect, useRef } from "react";
import type { ReactNode, Ref } from "react";
import { Pressable, StyleSheet } from "react-native";
import type { PressableProps, StyleProp, ViewInstance, ViewStyle } from "react-native";
import Animated, { Easing, ReduceMotion, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import { EASE_OUT as CURVE, DURATION, SPRINGS, springPhysics } from "@grabberx/shared/lib/motion-core";
import { SPRINGS as EXPRESSIVE } from "../core/expressive";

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

/** The PC's springs (`packages/shared/src/lib/motion-core.ts`). Reanimated finishes them at once when the phone has animations off. */
export const SPRING = {
  open: flying(0.24),
  close: flying(0.28),
  /** A grid's tiles settling into the size the pinch let go at. */
  pinch: { ...springPhysics({ damping: 1, response: 0.22 }), overshootClamping: true, energyThreshold: 2e-5, reduceMotion: ReduceMotion.System },
  pop: { ...springPhysics(SPRINGS.pop), reduceMotion: ReduceMotion.System },
  zoom: { ...springPhysics(SPRINGS.zoom), reduceMotion: ReduceMotion.System },
  sheet: { ...springPhysics(SPRINGS.sheet), reduceMotion: ReduceMotion.System },
  release: { ...springPhysics(SPRINGS.release), reduceMotion: ReduceMotion.System },
  menu: { ...springPhysics(SPRINGS.menu), reduceMotion: ReduceMotion.System },
  /** The floating tab bar, which answers a scroll and so must settle without a bounce. */
  bar: { ...springPhysics({ damping: 1, response: 0.3 }), overshootClamping: true, reduceMotion: ReduceMotion.System },
};

/** A spring of the PC's glass kit, given as speed (`omega`) and damping ratio (`zeta`), as Reanimated takes it. */
export function glassSpring(omega: number, zeta: number) {
  return { mass: 1, stiffness: omega * omega, damping: 2 * zeta * omega, reduceMotion: ReduceMotion.System };
}

/** The glass kit's springs (`SPRINGS` in src/components/liquid-glass/engine.ts and `PRESS` in its physics.ts). */
export const GLASS_SPRING = {
  /** A knob, thumb or lens turning from a resting pill into clear glass, and back. */
  press: glassSpring(16, 0.6),
  /** A lens sliding to the newly chosen option. */
  slide: glassSpring(14, 0.75),
  /** A dragged lens following the finger. */
  drag: glassSpring(40, 0.999),
  dropletOut: glassSpring(5, 0.72),
  dropletIn: glassSpring(13, 0.7),
};

export const EASE_OUT = Easing.bezier(...CURVE);

/** Material 3 Expressive's springs (core/expressive.ts) for what arrives in the Material look, and how it leaves. */
export const M3 = {
  /** A menu or a dialog growing to its size, a little past it and back. */
  enter: { ...EXPRESSIVE.standard, reduceMotion: ReduceMotion.System },
  /** A sheet: past its end the page would show under it. */
  rise: { ...EXPRESSIVE.standard, overshootClamping: true, reduceMotion: ReduceMotion.System },
  /** Coming into sight, which has no bounce. */
  appear: { ...EXPRESSIVE.effects, reduceMotion: ReduceMotion.System },
  /** Something leaving, quicker than it came. */
  exit: { duration: 150, easing: Easing.bezier(0.3, 0, 0.8, 0.15), reduceMotion: ReduceMotion.System },
};

/** A colour or a small fade. */
export const FAST = { duration: DURATION.press, easing: Easing.linear };
/** Something that changes in its place, such as a bar that comes and goes. */
export const QUICK = { duration: DURATION.menu, easing: EASE_OUT };
/** Something that arrives. */
export const BASE = { duration: DURATION.dialog, easing: EASE_OUT };
/** Something that leaves. */
export const EXIT = { duration: DURATION.exit, easing: EASE_OUT };
const PRESS_IN = { duration: DURATION.press, easing: EASE_OUT };
const PRESS_OUT = QUICK;

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** A button that shrinks a little under the finger, as the PC's `active:scale-[0.97]`. */
export function PressScale({
  to = 0.97,
  dim,
  progress,
  style,
  children,
  onPressIn,
  onPressOut,
  ...props
}: Omit<PressableProps, "style" | "children"> & {
  to?: number;
  dim?: number;
  /** How far it is pressed in, 0 to 1, for an owner that needs to know where it is drawn. */
  progress?: SharedValue<number>;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
  ref?: Ref<ViewInstance>;
}) {
  const own = useSharedValue(0);
  const pressed = progress ?? own;
  const shrink = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - (1 - to) * pressed.value }],
    ...(dim === undefined ? null : { opacity: 1 - (1 - dim) * pressed.value }),
  }));
  return (
    <AnimatedPressable
      {...props}
      onPressIn={(event) => {
        pressed.value = withTiming(1, PRESS_IN);
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        pressed.value = withTiming(0, PRESS_OUT);
        onPressOut?.(event);
      }}
      style={[style, shrink]}
    >
      {children}
    </AnimatedPressable>
  );
}

const CORNERS = ["borderRadius", "borderTopLeftRadius", "borderTopRightRadius", "borderBottomLeftRadius", "borderBottomRightRadius"] as const;

/** A row that is itself the button: a ground lies under its words at once, and leaves more slowly. The words stay as they are. */
export function PressGround({ ground, style, children, onPressIn, onPressOut, ...props }: Omit<PressableProps, "style" | "children"> & { ground: string; style?: StyleProp<ViewStyle>; children?: ReactNode; ref?: Ref<ViewInstance> }) {
  const on = useSharedValue(0);
  const fill = useAnimatedStyle(() => ({ opacity: on.value }));
  const flat = StyleSheet.flatten(style) ?? {};
  const corners = Object.fromEntries(CORNERS.map((name) => [name, flat[name]]));
  return (
    <Pressable
      {...props}
      onPressIn={(event) => {
        on.value = 1;
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        on.value = withTiming(0, PRESS_OUT);
        onPressOut?.(event);
      }}
      style={style}
    >
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: ground }, corners, fill]} />
      {children}
    </Pressable>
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

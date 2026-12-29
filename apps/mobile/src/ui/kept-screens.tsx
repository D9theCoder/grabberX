/**
 * What the router's tabs and stacks put their screens in, in place of react-native-screens (metro.config.js swaps the two files).
 * That one takes a screen out of Android's view tree as soon as another covers it, and puts the whole of it back at the next tab or
 * Back: a stop at every one of them, longer the more the screen holds. Here it stays, laid out, and invisible (`KeptScreenView`).
 */
import { useEffect } from "react";
import type { ReactNode } from "react";
import { Animated, Keyboard, StyleSheet, View } from "react-native";
import type { StyleProp, ViewProps, ViewStyle } from "react-native";
import { KeptScreenView } from "../../modules/system";

/** 0 is out of sight, 1 is on its way or under another, 2 is in front. A stack animates it. */
type Activity = number | Animated.AnimatedInterpolation<number>;

/** For whatever is kept out of sight: opacity 0 stops all that is in it. */
export const Kept = Animated.createAnimatedComponent(KeptScreenView ?? View);

export function MaybeScreenContainer({ enabled: _enabled, hasTwoStates: _states, ...props }: ViewProps & { enabled?: boolean; hasTwoStates?: boolean }) {
  return <View {...props} />;
}

export function MaybeScreen({
  active,
  style,
  children,
  enabled: _enabled,
  homeIndicatorHidden: _indicator,
  ...props
}: Omit<ViewProps, "style"> & { active: Activity; enabled?: boolean; homeIndicatorHidden?: boolean; style?: StyleProp<ViewStyle>; children?: ReactNode }) {
  const gone = active === 0;
  // A field in a screen that leaves the tree loses the keyboard by itself. This one stays in it.
  useEffect(() => {
    if (gone) Keyboard.dismiss();
  }, [gone]);
  const opacity = typeof active === "number" ? (gone ? 0 : 1) : active.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: "clamp" });
  return (
    <Kept
      {...props}
      collapsable={false}
      accessibilityElementsHidden={gone}
      importantForAccessibility={gone ? "no-hide-descendants" : "auto"}
      style={[style, { opacity }]}
    >
      <View style={StyleSheet.absoluteFill} pointerEvents={gone ? "none" : "box-none"}>
        {children}
      </View>
    </Kept>
  );
}

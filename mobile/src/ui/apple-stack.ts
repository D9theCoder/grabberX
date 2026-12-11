import { useNavigation } from "expo-router";
import { CardStyleInterpolators, TransitionPresets } from "expo-router/js-stack";
import type { StackCardStyleInterpolator, StackNavigationOptions, StackNavigationProp } from "expo-router/js-stack";
import { useLayoutEffect } from "react";
import { Easing } from "react-native";

/**
 * Pushing and popping as UINavigationController does it, with its swipe back: the screen follows the finger, the one
 * under it slides a third of the width behind it, dims a little, and both settle on the iOS spring.
 *
 * Android's own Back gesture takes a touch that starts within about 24 dp of the edge (more with a bigger setting),
 * so this one answers anywhere in the left part of the screen instead.
 */
export const SWIPE_BACK_DP = 120;

/**
 * Android draws no shadow from `shadowRadius`, which is what the iOS interpolator asks for, so the edge of the card
 * casts one with `boxShadow` instead. It sits off the screen once the card is in place.
 */
const forAppleSlide: StackCardStyleInterpolator = (props) => {
  const { cardStyle, overlayStyle } = CardStyleInterpolators.forHorizontalIOS(props);
  return {
    cardStyle,
    overlayStyle,
    shadowStyle: {
      opacity: props.current.progress.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: "clamp" }),
      boxShadow: [{ offsetX: -1, offsetY: 0, blurRadius: 10, color: "rgba(0, 0, 0, 0.3)" }],
    },
  };
};

export const APPLE_MOTION: StackNavigationOptions = {
  ...TransitionPresets.SlideFromRightIOS,
  cardStyleInterpolator: forAppleSlide,
  cardOverlayEnabled: true,
  cardShadowEnabled: true,
  gestureResponseDistance: SWIPE_BACK_DP,
};

const FADE = { animation: "timing", config: { duration: 250, easing: Easing.out(Easing.cubic) } } as const;

/** For a screen that opens around something that flies into it: a fade, with the screen below left where it is. */
export const FADE_MOTION: StackNavigationOptions = {
  transitionSpec: { open: FADE, close: FADE },
  cardStyleInterpolator: ({ current }) => ({
    cardStyle: { opacity: current.progress.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: "clamp" }) },
  }),
  cardOverlayEnabled: false,
  cardShadowEnabled: false,
};

export function appleStack(paper: string): StackNavigationOptions {
  return { ...APPLE_MOTION, headerShown: false, gestureEnabled: true, cardStyle: { backgroundColor: paper } };
}

export type StackNavigation = StackNavigationProp<Record<string, object | undefined>>;

/** Swipe back is for the screen, so a screen whose own sideways touches (a viewer, a drag to select) must keep them turns it off. */
export function useSwipeBack(enabled: boolean) {
  const navigation = useNavigation<StackNavigation>();
  useLayoutEffect(() => navigation.setOptions({ gestureEnabled: enabled }), [navigation, enabled]);
}

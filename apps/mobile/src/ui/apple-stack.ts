import { useNavigation } from "expo-router";
import { CardStyleInterpolators, TransitionPresets } from "expo-router/js-stack";
import type { StackCardStyleInterpolator, StackNavigationOptions, StackNavigationProp } from "expo-router/js-stack";
import { useEffect, useState } from "react";
import { DURATION, EASE_OUT } from "@grabberx/shared/lib/motion-core";
import { Easing } from "react-native";

/**
 * Pushing and popping move as UINavigationController does it: the screen under slides a third of the width behind the
 * one on top, dims a little, and both settle on the iOS spring. There is no swipe back of the app's own: a sideways
 * touch belongs to the screen, and going back is the header's button or Android's Back.
 */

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
};

const FADE = { animation: "timing", config: { duration: DURATION.dialog, easing: Easing.bezier(EASE_OUT[0], EASE_OUT[1], EASE_OUT[2], EASE_OUT[3]) } } as const;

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
  return { ...APPLE_MOTION, headerShown: false, gestureEnabled: false, cardStyle: { backgroundColor: paper } };
}

export type StackNavigation = StackNavigationProp<Record<string, object | undefined>>;

/** Longer than any way in. A screen that came in without one says nothing about it. */
const SETTLED_AFTER_MS = 800;

/** False while the screen is still on its way in, for what can wait to be built until it is there. */
export function useSettled(): boolean {
  const navigation = useNavigation<StackNavigation>();
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const settle = () => setSettled(true);
    const stop = navigation.addListener("transitionEnd", settle);
    const timer = setTimeout(settle, SETTLED_AFTER_MS);
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [navigation]);
  return settled;
}

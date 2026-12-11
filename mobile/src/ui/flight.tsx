import { Image } from "expo-image";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import type { ViewInstance } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { Rect } from "@/lib/motion-core";
import { currentFlights, flightFrame, flightLayout, isAway, removeFlight, subscribeFlights, watchAway } from "./flight-store";
import type { Flying } from "./flight-store";
import { FAST, SPRING } from "./motion";

export { fly, hasLandings, holdAway, interruptLandings, whileLanding } from "./flight-store";
export type { Flight, FlightSpec } from "./flight-store";

export function useAway(key: string): boolean {
  const watch = useCallback((listener: () => void) => watchAway(key, listener), [key]);
  return useSyncExternalStore(watch, () => isAway(key));
}

/** Where a view is in the window, which is where flights are placed from. Null while it isn't laid out. */
export function windowRect(view: ViewInstance | null): Promise<Rect | null> {
  return new Promise((resolve) => {
    if (!view) return resolve(null);
    view.measureInWindow((left, top, width, height) => resolve(width > 0 && height > 0 ? { left, top, width, height } : null));
  });
}

/** Over everything, in window coordinates. */
export function FlightLayer() {
  const shown = useSyncExternalStore(subscribeFlights, currentFlights);
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {shown.map((flight) => (
        <Copy key={flight.id} flight={flight} />
      ))}
    </View>
  );
}

/**
 * Carries a copy of a picture from one place on screen to another as one object, cropping or unfolding it on the
 * way: the box changes shape and the picture covers it. Nothing is laid out again while it moves.
 */
function Copy({ flight }: { flight: Flying }) {
  const progress = useSharedValue(0);
  const opacity = useSharedValue(1);
  const { from, to, radiusFrom = 0, radiusTo = 0 } = flight;
  const layout = flightLayout(from, to);
  const rounded = radiusFrom > 0 || radiusTo > 0;

  useEffect(() => {
    progress.value = withSpring(1, SPRING[flight.spring ?? "zoom"], () => {
      "worklet";
      scheduleOnRN(flight.landed);
    });
  }, []);

  useEffect(() => {
    if (!flight.ending) return;
    opacity.value = withTiming(0, FAST, () => {
      "worklet";
      scheduleOnRN(removeFlight, flight.id);
    });
  }, [flight.ending]);

  const box = useAnimatedStyle(() => {
    const p = progress.value;
    const frame = flightFrame(from, to, layout, p);
    return {
      opacity: opacity.value,
      transform: [{ translateX: frame.x }, { translateY: frame.y }, { scaleX: frame.scaleX }, { scaleY: frame.scaleY }],
      // Only the album's flight is rounded, between two squares, so one scale undoes it. Corners cost no layout.
      ...(rounded ? { borderRadius: (radiusFrom + (radiusTo - radiusFrom) * p) / frame.scaleX } : null),
    };
  });
  const picture = useAnimatedStyle(() => {
    const frame = flightFrame(from, to, layout, progress.value);
    return { transform: [{ scaleX: frame.pictureScaleX }, { scaleY: frame.pictureScaleY }] };
  });

  return (
    <Animated.View style={[styles.copy, layout.box, box]}>
      <Animated.View style={[styles.picture, layout.picture, picture]}>
        <Image
          source={flight.source}
          placeholder={flight.placeholder}
          placeholderContentFit="cover"
          contentFit="cover"
          cachePolicy="memory-disk"
          transition={0}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  copy: { position: "absolute", overflow: "hidden" },
  picture: { position: "absolute" },
});

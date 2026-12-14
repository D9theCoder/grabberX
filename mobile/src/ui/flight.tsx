import { Image } from "expo-image";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import type { ViewInstance } from "react-native";
import Animated, { useAnimatedStyle, useFrameCallback, useReducedMotion, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { Rect } from "@grabberx/shared/lib/motion-core";
import { currentFlights, flightFrame, flightLayout, isAway, pinnedFrame, removeFlight, subscribeFlights, watchAway } from "./flight-store";
import type { Flying } from "./flight-store";
import { FAST, SPRING } from "./motion";

const MAX_STEP_MS = 20;

export { fly, hasLandings, holdAway, interruptLandings, pin, whileLanding } from "./flight-store";
export type { Flight, FlightSpec, PinnedFlight } from "./flight-store";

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
      {shown.map((flight) => (flight.pinned ? <PinnedCopy key={flight.id} flight={flight} /> : <Copy key={flight.id} flight={flight} />))}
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

/**
 * A copy that waits over the picture it was made from until it is told where to go, then flies there on the zoom
 * spring, its corners going from the cover's to the tile's. Laid out once; only transforms and corners change.
 */
function PinnedCopy({ flight }: { flight: Flying }) {
  const progress = useSharedValue(0);
  const speed = useSharedValue(0);
  const opacity = useSharedValue(1);
  const { from, radiusFrom = 0 } = flight;
  const { size, to: destination } = flight.pinned!;
  const target = useSharedValue<Rect>(from);
  const radiusTo = useSharedValue(flight.radiusTo ?? 0);
  const reduced = useReducedMotion();
  const { stiffness, damping } = SPRING[flight.spring ?? "zoom"];

  // It sets off while the album's first layout still holds the UI thread. A spring on the clock would spend those
  // frames unseen and jump most of the way at once; stepped no more than a frame at a time, it only waits.
  const done = useSharedValue(false);
  const arrive = () => {
    clock.setActive(false);
    flight.landed();
  };
  const clock = useFrameCallback(({ timeSincePreviousFrame }) => {
    "worklet";
    if (done.value) return;
    const steps = Math.max(1, Math.round(Math.min(timeSincePreviousFrame ?? 16, MAX_STEP_MS) / 4));
    const dt = Math.min(timeSincePreviousFrame ?? 16, MAX_STEP_MS) / 1000 / steps;
    for (let step = 0; step < steps; step++) {
      speed.value += (stiffness * (1 - progress.value) - damping * speed.value) * dt;
      progress.value += speed.value * dt;
    }
    if (Math.abs(1 - progress.value) < 1e-3 && Math.abs(speed.value) < 1e-2) {
      progress.value = 1;
      done.value = true;
      scheduleOnRN(arrive);
    }
  }, false);

  useEffect(() => {
    if (!destination) return;
    target.value = destination;
    radiusTo.value = flight.radiusTo ?? 0;
    if (reduced) {
      progress.value = 1;
      flight.landed();
    } else {
      clock.setActive(true);
    }
    return () => clock.setActive(false);
  }, [destination]);

  useEffect(() => {
    if (!flight.ending) return;
    opacity.value = withTiming(0, FAST, () => {
      "worklet";
      scheduleOnRN(removeFlight, flight.id);
    });
  }, [flight.ending]);

  const box = useAnimatedStyle(() => {
    const p = progress.value;
    const frame = pinnedFrame(from, target.value, size, p);
    return {
      opacity: opacity.value,
      transform: [{ translateX: frame.x }, { translateY: frame.y }, { scaleX: frame.scaleX }, { scaleY: frame.scaleY }],
      borderRadius: (radiusFrom + (radiusTo.value - radiusFrom) * p) / frame.scaleX,
    };
  });

  const place = { left: from.left + (from.width - size) / 2, top: from.top + (from.height - size) / 2, width: size, height: size };
  return (
    <Animated.View style={[styles.copy, place, box]}>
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
  );
}

const styles = StyleSheet.create({
  copy: { position: "absolute", overflow: "hidden" },
  picture: { position: "absolute" },
});

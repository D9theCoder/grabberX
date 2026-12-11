import { Image } from "expo-image";
import type { ImageSource } from "expo-image";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import type { ViewInstance } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { Rect } from "@/lib/motion-core";
import { FAST, SPRING } from "./motion";

export interface FlightSpec {
  source: ImageSource | string;
  /** Shown while `source` loads, e.g. the thumbnail already on screen. */
  placeholder?: ImageSource | string;
  /** Both in window coordinates. */
  from: Rect;
  to: Rect;
  radiusFrom?: number;
  radiusTo?: number;
  spring?: keyof typeof SPRING;
  /** The part of the window the copy stays inside, e.g. a grid under a header. */
  clip?: Rect;
}

interface Flying extends FlightSpec {
  id: number;
  ending: boolean;
  landed: () => void;
}

export interface Flight {
  /** Resolves when the picture is at its destination; it stays there until `end`. */
  landed: Promise<void>;
  /** Takes the copy away, fading if the real picture may not be drawn yet. */
  end: (fade?: boolean) => void;
}

let flights: readonly Flying[] = [];
const listeners = new Set<() => void>();
let ids = 0;

function publish(next: readonly Flying[]) {
  flights = next;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const remove = (id: number) => publish(flights.filter((flight) => flight.id !== id));

// The pictures that are somewhere else right now, so their tiles or covers leave a gap where they were.
const NONE: ReadonlySet<string> = new Set();
let away: string | null = null;
let moving = NONE;
// By picture, so taking one away doesn't wake every tile on screen.
const watching = new Map<string, Set<() => void>>();

const tell = (key: string) => {
  for (const listener of watching.get(key) ?? []) listener();
};

/** The one picture the viewer or an album transition has taken. */
export function setAway(key: string | null) {
  if (away === key) return;
  const before = away;
  away = key;
  if (before !== null) tell(before);
  if (key !== null) tell(key);
}

/** The tiles a grid is moving to new places. */
export function setMoving(keys: ReadonlySet<string> | null) {
  const before = moving;
  moving = keys ?? NONE;
  for (const key of before) if (!moving.has(key)) tell(key);
  for (const key of moving) if (!before.has(key)) tell(key);
}

export function useAway(key: string): boolean {
  const watch = useCallback(
    (listener: () => void) => {
      const own = watching.get(key) ?? new Set<() => void>();
      watching.set(key, own.add(listener));
      return () => {
        own.delete(listener);
        if (own.size === 0) watching.delete(key);
      };
    },
    [key],
  );
  return useSyncExternalStore(watch, () => away === key || moving.has(key));
}

/**
 * Carries a copy of a picture from one place on screen to another as one object, cropping or unfolding it on the
 * way: the box changes shape and the picture covers it.
 */
export function fly(spec: FlightSpec): Flight {
  const id = ++ids;
  let landed: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    // A flight whose screen went away must not leave its caller waiting.
    const timer = setTimeout(resolve, 1500);
    landed = () => {
      clearTimeout(timer);
      resolve();
    };
  });
  publish([...flights, { ...spec, id, ending: false, landed }]);
  return {
    landed: done,
    end: (fade = true) => {
      if (!fade) remove(id);
      else publish(flights.map((flight) => (flight.id === id ? { ...flight, ending: true } : flight)));
    },
  };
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
  const shown = useSyncExternalStore(subscribe, () => flights);
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {shown.map((flight) => (
        <Copy key={flight.id} flight={flight} />
      ))}
    </View>
  );
}

function Copy({ flight }: { flight: Flying }) {
  const progress = useSharedValue(0);
  const opacity = useSharedValue(1);
  const { from, to, radiusFrom = 0, radiusTo = 0, clip } = flight;
  const originX = clip?.left ?? 0;
  const originY = clip?.top ?? 0;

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
      scheduleOnRN(remove, flight.id);
    });
  }, [flight.ending]);

  const box = useAnimatedStyle(() => {
    const p = progress.value;
    return {
      left: from.left + (to.left - from.left) * p - originX,
      top: from.top + (to.top - from.top) * p - originY,
      width: from.width + (to.width - from.width) * p,
      height: from.height + (to.height - from.height) * p,
      borderRadius: radiusFrom + (radiusTo - radiusFrom) * p,
      opacity: opacity.value,
    };
  });

  const copy = (
    <Animated.View style={[styles.copy, box]}>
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
  if (!clip) return copy;
  return <View style={[styles.copy, { left: clip.left, top: clip.top, width: clip.width, height: clip.height }]}>{copy}</View>;
}

const styles = StyleSheet.create({
  copy: { position: "absolute", overflow: "hidden" },
});

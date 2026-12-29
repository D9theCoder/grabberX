/** The slider of the looks without glass: Classic's line with a round thumb, and Material 3's (docs/DESIGN.md §8.3). */
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useLook } from "./look";
import { FAST } from "./motion";
import { ON_STAGE, useColors, useMaterial } from "./theme";

export interface SliderProps {
  label: string;
  value: number;
  /** The value as it is written, for screen readers. */
  valueText?: string;
  min?: number;
  max: number;
  /** 0 for any value. */
  step?: number;
  onChange: (value: number) => void;
  /** The finger has let go, at this value. */
  onDone?: (value: number) => void;
  /** On the video player's dark panel, where Classic's line is white. */
  stage?: boolean;
  disabled?: boolean;
}

const CLASSIC = { height: 36, track: 4, thumb: 26 };
/** Expressive's small slider: a 24 dp track that stops 6 dp short of a 4 × 44 handle, which thins to 2 while it is held. */
const MATERIAL = { height: 44, track: 24, handle: 4, held: 2, gap: 6, inner: 2, outer: 8, stop: 4 };

const share01 = (value: number) => {
  "worklet";
  return Math.min(1, Math.max(0, value));
};

export function PlainSlider({ label, value, valueText, min = 0, max, step = 1, onChange, onDone, stage, disabled = false }: SliderProps) {
  const colors = useColors();
  const m = useMaterial();
  const { material, still } = useLook();
  const [width, setWidth] = useState(0);
  const [held, setHeld] = useState(false);
  const fraction = max > min ? share01((value - min) / (max - min)) : 0;
  const at = useSharedValue(fraction);
  const from = useSharedValue({ x: 0, share: 0 });
  const dragging = useSharedValue(false);
  // The gestures keep what they saw when they were set up, before the track was measured.
  const span = useSharedValue(0);
  const latest = useRef({ value, onChange, onDone, min, max, step });
  latest.current = { value, onChange, onDone, min, max, step };
  useEffect(() => {
    span.value = width;
  }, [width, span]);
  useEffect(() => {
    at.value = still ? fraction : withTiming(fraction, FAST);
  }, [fraction, still, at]);

  const set = (share: number, done: boolean) => {
    const { min, max, step } = latest.current;
    const raw = min + share01(share) * (max - min);
    const next = step > 0 ? Math.min(max, Math.max(min, Math.round(raw / step) * step)) : raw;
    if (next !== latest.current.value) latest.current.onChange(next);
    if (done) latest.current.onDone?.(next);
  };
  const drag = usePanGesture({
    enabled: !disabled,
    // Sideways is the slider's; up and down stays with the page's scroll.
    activeOffsetX: [-6, 6],
    failOffsetY: [-10, 10],
    onBegin: (event) => {
      const off = Math.abs(event.x - at.value * span.value) > CLASSIC.thumb;
      from.value = { x: event.x, share: off && span.value > 0 ? share01(event.x / span.value) : at.value };
      scheduleOnRN(setHeld, true);
    },
    onActivate: () => {
      dragging.value = true;
    },
    onUpdate: (event) => {
      if (span.value > 0) scheduleOnRN(set, share01(from.value.share + (event.x - from.value.x) / span.value), false);
    },
    onFinalize: (event) => {
      scheduleOnRN(setHeld, false);
      if (!dragging.value) return;
      dragging.value = false;
      scheduleOnRN(set, share01(from.value.share + (event.x - from.value.x) / Math.max(1, span.value)), true);
    },
  });
  const tap = useTapGesture({
    enabled: !disabled,
    onDeactivate: (event) => {
      if (!event.canceled && span.value > 0) scheduleOnRN(set, share01(event.x / span.value), true);
    },
  });
  const gesture = useCompetingGestures(drag, tap);

  const size = material ? MATERIAL.handle : CLASSIC.thumb;
  const gap = material ? MATERIAL.gap : 0;
  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: at.value * Math.max(0, span.value - size) }] }), [size]);
  // Classic's line runs on under the thumb; Material's ends short of it.
  const filled = useAnimatedStyle(() => ({ width: Math.max(0, at.value * Math.max(0, span.value - size) + (gap > 0 ? -gap : size / 2)) }), [size, gap]);
  const rest = useAnimatedStyle(() => ({ left: at.value * Math.max(0, span.value - size) + size + gap }), [size, gap]);
  const { height, track } = material ? MATERIAL : CLASSIC;
  const line = { height: track, top: (height - track) / 2 };

  return (
    <GestureDetector gesture={gesture}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityState={{ disabled }}
        accessibilityValue={{ min, max, now: value, text: valueText }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(event) => {
          if (disabled) return;
          const jump = Math.max(step || (max - min) / 100, Math.round((max - min) / 20));
          set((value - min + (event.nativeEvent.actionName === "increment" ? jump : -jump)) / (max - min), true);
        }}
        style={[styles.slider, { height }, disabled && styles.off]}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      >
        {material ? (
          <>
            <Animated.View style={[styles.line, styles.rest, line, { backgroundColor: m.secondaryContainer }, rest]}>
              <View style={[styles.stop, { backgroundColor: m.primary }]} />
            </Animated.View>
            <Animated.View style={[styles.line, styles.filled, line, { backgroundColor: m.primary }, filled]} />
            <Animated.View style={[styles.handle, thumb]} pointerEvents="none">
              <View style={[styles.handleFace, { width: held ? MATERIAL.held : MATERIAL.handle, backgroundColor: m.primary }]} />
            </Animated.View>
          </>
        ) : (
          <>
            <View style={[styles.line, styles.whole, line, { backgroundColor: stage ? "rgba(252,252,252,0.3)" : colors.switchOff }]} />
            <Animated.View style={[styles.line, styles.round, line, { backgroundColor: stage ? ON_STAGE : colors.accent }, filled]} />
            <Animated.View style={[styles.thumb, thumb]} pointerEvents="none" />
          </>
        )}
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  slider: { overflow: "visible" },
  off: { opacity: 0.5 },
  line: { position: "absolute", left: 0 },
  whole: { right: 0, borderRadius: CLASSIC.track / 2 },
  round: { borderRadius: CLASSIC.track / 2 },
  filled: {
    borderTopLeftRadius: MATERIAL.outer,
    borderBottomLeftRadius: MATERIAL.outer,
    borderTopRightRadius: MATERIAL.inner,
    borderBottomRightRadius: MATERIAL.inner,
  },
  rest: {
    right: 0,
    borderTopRightRadius: MATERIAL.outer,
    borderBottomRightRadius: MATERIAL.outer,
    borderTopLeftRadius: MATERIAL.inner,
    borderBottomLeftRadius: MATERIAL.inner,
    alignItems: "flex-end",
    justifyContent: "center",
    overflow: "hidden",
  },
  stop: { width: MATERIAL.stop, height: MATERIAL.stop, borderRadius: MATERIAL.stop / 2, marginRight: (MATERIAL.track - MATERIAL.stop) / 2 },
  handle: { position: "absolute", left: 0, top: 0, bottom: 0, width: MATERIAL.handle, alignItems: "center" },
  handleFace: { flex: 1, borderRadius: MATERIAL.handle / 2 },
  thumb: {
    position: "absolute",
    left: 0,
    top: (CLASSIC.height - CLASSIC.thumb) / 2,
    width: CLASSIC.thumb,
    height: CLASSIC.thumb,
    borderRadius: CLASSIC.thumb / 2,
    backgroundColor: "#ffffff",
    boxShadow: "0 1px 4px rgba(0,0,0,0.3)",
  },
});

import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { Backdrop, Glass } from "./glass";
import { useLook } from "./look";
import { SPRING } from "./motion";
import { useColors } from "./theme";

const THUMB = { width: 40, height: 26 };
const HEIGHT = 36;

/** A track with a lens of glass for a handle: it shows the track through itself and swells while it is held. */
export function Slider({
  label,
  value,
  valueText,
  min = 0,
  max,
  step = 1,
  onChange,
}: {
  label: string;
  value: number;
  /** The value as it is written, for screen readers. */
  valueText?: string;
  min?: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
}) {
  const colors = useColors();
  const { solid } = useLook();
  const [width, setWidth] = useState(0);
  const held = useSharedValue(0);
  const travel = Math.max(0, width - THUMB.width);
  const left = ((value - min) / (max - min)) * travel;

  const set = (next: number) => {
    const stepped = Math.min(max, Math.max(min, Math.round(next / step) * step));
    if (stepped !== value) onChange(stepped);
  };
  const at = (x: number) => {
    if (travel > 0) set(min + ((x - THUMB.width / 2) / travel) * (max - min));
  };

  const drag = usePanGesture({
    runOnJS: true,
    // Sideways is the slider's; up and down stays with the page's scroll.
    activeOffsetX: [-6, 6],
    failOffsetY: [-10, 10],
    onActivate: () => {
      held.value = withSpring(1, SPRING.pop);
    },
    onUpdate: (event) => at(event.x),
    onFinalize: () => {
      held.value = withSpring(0, SPRING.pop);
    },
  });
  const tap = useTapGesture({
    runOnJS: true,
    onDeactivate: (event) => {
      if (!event.canceled) at(event.x);
    },
  });
  const gesture = useCompetingGestures(drag, tap);
  const swell = useAnimatedStyle(() => ({ transform: [{ scale: 1 + 0.25 * held.value }] }));

  return (
    <GestureDetector gesture={gesture}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ min, max, now: value, text: valueText }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(event) => {
          const jump = Math.max(step, Math.round((max - min) / 20));
          set(value + (event.nativeEvent.actionName === "increment" ? jump : -jump));
        }}
        style={styles.slider}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      >
        <Backdrop active={!solid} style={[StyleSheet.absoluteFill, styles.track, { backgroundColor: colors.sunken }]}>
          <View style={[styles.rail, { backgroundColor: colors.line }]}>
            <View style={[styles.filled, { width: left + THUMB.width / 2, backgroundColor: colors.accent }]} />
          </View>
        </Backdrop>
        <Animated.View style={[styles.thumb, { left }, swell]} pointerEvents="none">
          <Glass
            radius={THUMB.height / 2}
            tint={{ color: "#ffffff", strength: 1 }}
            style={[StyleSheet.absoluteFill, solid && { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.ink3 }]}
          />
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  slider: { height: HEIGHT, justifyContent: "center" },
  track: { justifyContent: "center" },
  rail: { height: 6, borderRadius: 3, overflow: "hidden" },
  filled: { height: 6 },
  thumb: { position: "absolute", top: (HEIGHT - THUMB.height) / 2, width: THUMB.width, height: THUMB.height },
});

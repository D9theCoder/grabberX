import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import Animated, { useAnimatedReaction, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { Backdrop, Glass } from "./glass";
import { useLook } from "./look";
import { GLASS_SPRING, glassSpring } from "./motion";
import { ON_STAGE, useColors } from "./theme";

// The PC's slider (controls/RangeSlider.tsx) in its design units: a 132 × 68 pill at rest, a 245 × 120 lens held.
const REST = { width: 132, height: 68 };
const LENS = { width: 245, height: 120 };
const PRESS_LEAD = 22;
const THUMB = { width: 40, height: 26 };
const UNIT = THUMB.height / REST.height;
const HEIGHT = 36;
/** motionSmoothing and motionStretch: the thumb follows its value on a stiff spring, and squashes as it speeds. */
const FOLLOW = glassSpring(30, 1);
const STRETCH = 3;
const STRETCH_SPRING = glassSpring(18, 1);
const WHITE = { color: "#ffffff", strength: 1 };

/**
 * A track with a lens of glass for a handle: a white pill at rest that turns to a larger clear lens while it is held,
 * so the track shows through it, and stretches as it moves fast. `stage` is the video player's, on a dark picture.
 */
export function Slider({
  label,
  value,
  valueText,
  min = 0,
  max,
  step = 1,
  onChange,
  onDone,
  stage,
}: {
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
  stage?: boolean;
}) {
  const colors = useColors();
  const { solid, still } = useLook();
  const [width, setWidth] = useState(0);
  const [held, setHeld] = useState(false);
  const [touch, setTouch] = useState({ x: 0, y: 0 });
  const travel = Math.max(0, width - THUMB.width);
  const fraction = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;
  const at = useSharedValue(fraction);
  const press = useSharedValue(0);
  const stretch = useSharedValue(0);
  const dragging = useSharedValue(false);
  // The gestures keep what they saw when they were set up, before the track was measured: the width reaches them
  // through a shared value and everything else through this ref.
  const latest = useRef({ value, onChange, onDone, min, max, step });
  latest.current = { value, onChange, onDone, min, max, step };
  const span = useSharedValue(travel);
  useEffect(() => {
    span.value = travel;
  }, [travel, span]);

  useEffect(() => {
    if (dragging.value) return;
    at.value = still ? fraction : withSpring(fraction, FOLLOW);
  }, [fraction, still, at, dragging]);
  useEffect(() => {
    press.value = still ? (held ? 1 : 0) : withSpring(held ? 1 : 0, GLASS_SPRING.press);
  }, [held, still, press]);

  // Velocity-driven squash and stretch, as RangeSlider's step does.
  useAnimatedReaction(
    () => at.value,
    (now, before) => {
      if (before === null || still) return;
      const speed = (now - before) * travel * 60;
      stretch.value = withSpring(Math.max(-0.04, Math.min(0.04, speed * 3e-5 * STRETCH)), STRETCH_SPRING);
    },
    [travel, still],
  );

  const valueOf = (share: number) => {
    const { min, max, step } = latest.current;
    const raw = min + Math.min(1, Math.max(0, share)) * (max - min);
    return step > 0 ? Math.min(max, Math.max(min, Math.round(raw / step) * step)) : raw;
  };
  const set = (share: number, done: boolean) => {
    const next = valueOf(share);
    if (next !== latest.current.value) latest.current.onChange(next);
    if (done) latest.current.onDone?.(next);
  };
  const hold = (x: number, y: number) => {
    setTouch({ x, y });
    setHeld(true);
  };

  const drag = usePanGesture({
    // Sideways is the slider's; up and down stays with the page's scroll.
    activeOffsetX: [-6, 6],
    failOffsetY: [-10, 10],
    onBegin: (event) => {
      scheduleOnRN(hold, event.absoluteX, event.absoluteY);
    },
    onActivate: () => {
      dragging.value = true;
    },
    onUpdate: (event) => {
      if (span.value <= 0) return;
      const share = Math.min(1, Math.max(0, (event.x - THUMB.width / 2) / span.value));
      at.value = withSpring(share, FOLLOW);
      scheduleOnRN(set, share, false);
    },
    onFinalize: () => {
      scheduleOnRN(setHeld, false);
      if (!dragging.value) return;
      dragging.value = false;
      scheduleOnRN(set, at.value, true);
    },
  });
  const tap = useTapGesture({
    onDeactivate: (event) => {
      if (event.canceled || span.value <= 0) return;
      const share = Math.min(1, Math.max(0, (event.x - THUMB.width / 2) / span.value));
      scheduleOnRN(set, share, true);
    },
  });
  const gesture = useCompetingGestures(drag, tap);

  const filled = useAnimatedStyle(() => ({ width: at.value * travel + THUMB.width / 2 }), [travel]);
  const thumb = useAnimatedStyle(() => {
    const p = Math.max(-0.12, Math.min(1.15, press.value));
    const pc = Math.max(0, Math.min(1, press.value));
    const s = Math.abs(stretch.value);
    return {
      transform: [
        { translateX: at.value * travel + (stretch.value * -60 - PRESS_LEAD * pc) * UNIT },
        { scaleX: (1 + ((LENS.width / REST.width) - 1) * p) * (1 + s) },
        { scaleY: (1 + ((LENS.height / REST.height) - 1) * p) * (1 - s * 0.45) },
      ],
    };
  }, [travel]);

  return (
    <GestureDetector gesture={gesture}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ min, max, now: value, text: valueText }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(event) => {
          const jump = Math.max(step || (max - min) / 100, Math.round((max - min) / 20));
          const next = valueOf((value - min + (event.nativeEvent.actionName === "increment" ? jump : -jump)) / (max - min));
          latest.current.onChange(next);
          latest.current.onDone?.(next);
        }}
        style={styles.slider}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      >
        <Backdrop active={!solid} style={[StyleSheet.absoluteFill, styles.track, !stage && { backgroundColor: colors.sunken }]}>
          <View style={[styles.rail, { backgroundColor: stage ? "rgba(252,252,252,0.3)" : colors.line }]}>
            <Animated.View style={[styles.filled, { backgroundColor: stage ? ON_STAGE : colors.accent }, filled]} />
          </View>
        </Backdrop>
        <Animated.View style={[styles.thumb, thumb]} pointerEvents="none">
          <Glass
            lens
            pressed={held}
            touch={touch}
            clear={stage}
            radius={THUMB.height / 2}
            tint={WHITE}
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
  thumb: { position: "absolute", left: 0, top: (HEIGHT - THUMB.height) / 2, width: THUMB.width, height: THUMB.height },
});

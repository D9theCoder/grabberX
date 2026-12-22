import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useFrameCallback, useSharedValue, withSpring } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { Backdrop, Glass, useGlassRail, useRealGlass } from "./glass";
import { useLook } from "./look";
import { GLASS_SPRING, glassSpring } from "./motion";
import { PlainSlider } from "./plain-slider";
import type { SliderProps } from "./plain-slider";
import { ON_STAGE, STAGE, useColors } from "./theme";

// The PC's slider (controls/RangeSlider.tsx) in its design units: a 132 × 68 pill at rest, a 245 × 120 lens held.
const UNIT = 26 / 68;
const REST = { width: 132 * UNIT, height: 68 * UNIT };
const LENS = { width: 245 * UNIT, height: 120 * UNIT };
/** The held lens sits this much behind the finger, towards the start (PRESS_LEAD). */
const LEAD = 22 * UNIT;
const HEIGHT = 36;
/** Over a video the finger gets a taller band to land in; the glass is the same. */
const STAGE_HEIGHT = 48;
/** motionSmoothing and motionStretch: the thumb follows its value on a stiff spring, and squashes as it speeds. */
const FOLLOW = glassSpring(30, 1);
const STRETCH = 3;
const WHITE = { color: "#ffffff", strength: 1 };

const clamp = (value: number, low = 0, high = 1) => {
  "worklet";
  return Math.min(high, Math.max(low, value));
};

/** Where the middle of the thumb is, for a value's share of a track `width` wide, as far open as `press`. */
function centerOf(share: number, width: number, press: number) {
  "worklet";
  const p = clamp(press, -0.12, 1.15);
  const pc = clamp(press);
  const half = REST.width / 2 + (LENS.width / 2 - REST.width / 2) * p;
  const inset = half * (1 - 0.44 * pc);
  return clamp(share * width - LEAD * pc, inset, Math.max(inset, width - inset));
}

/** Picks a value along a line, drawn as the look in use draws it. `stage` is the video player's, on a dark picture. */
export function Slider(props: SliderProps) {
  const { glass } = useLook();
  return glass ? <GlassSlider {...props} /> : <PlainSlider {...props} />;
}

/**
 * A track with a lens of glass for a handle: a white pill at rest that turns to a larger clear lens while it is held,
 * so the track shows through it, and stretches as it moves fast.
 */
function GlassSlider({ label, value, valueText, min = 0, max, step = 1, onChange, onDone, stage, disabled = false }: SliderProps) {
  const colors = useColors();
  const rail = useGlassRail();
  const { solid, still } = useLook();
  const real = useRealGlass();
  const [width, setWidth] = useState(0);
  const [held, setHeld] = useState(false);
  const [touch, setTouch] = useState({ x: 0, y: 0 });
  const fraction = max > min ? clamp((value - min) / (max - min)) : 0;
  const at = useSharedValue(fraction);
  const press = useSharedValue(0);
  const stretch = useSharedValue(0);
  const last = useSharedValue(fraction);
  const dragging = useSharedValue(false);
  const from = useSharedValue({ x: 0, share: 0 });
  // The gestures keep what they saw when they were set up, before the track was measured: the width reaches them
  // through a shared value and everything else through this ref.
  const latest = useRef({ value, onChange, onDone, min, max, step });
  latest.current = { value, onChange, onDone, min, max, step };
  const span = useSharedValue(width);
  useEffect(() => {
    span.value = width;
  }, [width, span]);

  // Stops the clock once the thumb is still, so an idle slider asks for no frames.
  const stopClock = useRef(() => {});
  const rest = () => stopClock.current();
  const clock = useFrameCallback(({ timeSincePreviousFrame }) => {
    "worklet";
    // The stretch follows how fast the thumb moves, in the design's units, as RangeSlider's step does.
    const dt = clamp(timeSincePreviousFrame ?? 16, 1, 33) / 1000;
    const speed = (((at.value - last.value) / dt) * span.value) / UNIT;
    last.value = at.value;
    const target = clamp(speed * 3e-5 * STRETCH, -0.04, 0.04);
    const next = stretch.value + (target - stretch.value) * Math.min(1, dt * 18);
    stretch.value = target === 0 && Math.abs(next) < 2e-4 ? 0 : next;
    if (!dragging.value && stretch.value === 0) scheduleOnRN(rest);
  }, false);
  stopClock.current = () => clock.setActive(false);
  const wake = () => {
    if (!still) clock.setActive(true);
  };

  useEffect(() => {
    if (dragging.value) return;
    wake();
    at.value = still ? fraction : withSpring(fraction, FOLLOW);
  }, [fraction, still, at, dragging]);
  useEffect(() => {
    press.value = still ? (held ? 1 : 0) : withSpring(held ? 1 : 0, GLASS_SPRING.press);
  }, [held, still, press]);

  const valueOf = (share: number) => {
    const { min, max, step } = latest.current;
    const raw = min + clamp(share) * (max - min);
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
    wake();
  };

  const drag = usePanGesture({
    enabled: !disabled,
    // Sideways is the slider's; up and down stays with the page's scroll.
    activeOffsetX: [-6, 6],
    failOffsetY: [-10, 10],
    onBegin: (event) => {
      // A finger on the track, clear of the glass, takes the thumb to it once it drags.
      const center = centerOf(at.value, span.value, press.value);
      const off = Math.abs(event.x - center) > REST.width / 2 + 8 * UNIT;
      from.value = { x: event.x, share: off && span.value > 0 ? clamp(event.x / span.value) : at.value };
      scheduleOnRN(hold, event.absoluteX, event.absoluteY);
    },
    onActivate: () => {
      dragging.value = true;
    },
    onUpdate: (event) => {
      if (span.value <= 0) return;
      const share = clamp(from.value.share + (event.x - from.value.x) / span.value);
      at.value = withSpring(share, FOLLOW);
      scheduleOnRN(set, share, false);
    },
    onFinalize: (event) => {
      scheduleOnRN(setHeld, false);
      if (!dragging.value) return;
      dragging.value = false;
      const share = clamp(from.value.share + (event.x - from.value.x) / Math.max(1, span.value));
      scheduleOnRN(set, share, true);
    },
  });
  const tap = useTapGesture({
    enabled: !disabled,
    onDeactivate: (event) => {
      if (event.canceled || span.value <= 0) return;
      // A tap on the glass itself changes nothing; on the track it sends the thumb there.
      if (Math.abs(event.x - centerOf(at.value, span.value, 0)) <= REST.width / 2 + 8 * UNIT) return;
      const share = clamp(event.x / span.value);
      at.value = withSpring(share, FOLLOW);
      scheduleOnRN(wake);
      scheduleOnRN(set, share, true);
    },
  });
  const gesture = useCompetingGestures(drag, tap);

  const box = real ? LENS : REST;
  const height = stage ? STAGE_HEIGHT : HEIGHT;
  // Moved, not resized: a width goes through a layout that waits for React, and React works on every step of a drag, so
  // the line lagged behind the lens that shows it.
  const filled = useAnimatedStyle(() => ({ transform: [{ translateX: at.value * span.value }] }));
  const thumb = useAnimatedStyle(() => {
    const s = stretch.value;
    return {
      transform: [
        { translateX: centerOf(at.value, span.value, press.value) - box.width / 2 - 60 * UNIT * s },
        { scaleX: 1 + Math.abs(s) },
        { scaleY: 1 - Math.abs(s) * 0.45 },
      ],
    };
  }, [box]);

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
          const next = valueOf((value - min + (event.nativeEvent.actionName === "increment" ? jump : -jump)) / (max - min));
          latest.current.onChange(next);
          latest.current.onDone?.(next);
        }}
        style={[styles.slider, { height }, disabled && styles.off]}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      >
        <Backdrop active={!solid} local style={[StyleSheet.absoluteFill, styles.track, !stage && { backgroundColor: colors.sunken }]}>
          <View style={[styles.rail, { backgroundColor: stage ? "rgba(252,252,252,0.3)" : rail.off }]}>
            <Animated.View style={[styles.filled, { backgroundColor: stage ? ON_STAGE : rail.on }, filled]} />
          </View>
        </Backdrop>
        <Animated.View style={[styles.thumb, { width: box.width, height: box.height, top: (height - box.height) / 2 }, thumb]} pointerEvents="none">
          <Glass
            lens
            pressed={held}
            touch={touch}
            clear={stage}
            radius={box.height / 2}
            rest={REST}
            tint={WHITE}
            ground={stage ? STAGE : colors.sunken}
            style={[StyleSheet.absoluteFill, solid && { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.ink3 }]}
          />
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  slider: { justifyContent: "center" },
  off: { opacity: 0.5 },
  track: { justifyContent: "center" },
  rail: { height: 6, borderRadius: 3, overflow: "hidden" },
  // As long as the rail and just before its start; the rail cuts off what is outside it.
  filled: { height: 6, width: "100%", left: "-100%" },
  thumb: { position: "absolute", left: 0 },
});

/**
 * The PC's checkbox (src/components/liquid-glass/controls/Checkbox.tsx), with its sizes and springs: a glass cap a
 * fifth larger than the box, a fill and a check stroke that draws itself in, and a cap that swells while pressed. The
 * cap is drawn, not refracted: at this size the PC's bend amounts to the box reaching the cap's edge.
 */
import { LinearGradient } from "expo-linear-gradient";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, useColorScheme, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { useLook } from "./look";
import { glassSpring, GLASS_SPRING } from "./motion";
import { TOUCH } from "./theme";

const BOX = 22;
/** The cap overhangs the box. */
const CAP = 1.2;
const SWELL = 1.18;
const CAP_SIZE = BOX * CAP;
const FILL = glassSpring(18, 1);
// In hundredths of the box, around its middle.
const CHECK = "M-27 2L-8 20L29-20";
const STROKE = 13;
const ACCENT = "#3291FF";
// Where the stroke starts and ends across the cap, in points: the wipe that draws it in runs between them.
const TICK_START = ((60 - 27 - STROKE / 2) / 120) * CAP_SIZE;
const TICK_END = ((60 + 29 + STROKE / 2) / 120) * CAP_SIZE;

// One element for every box, whose props never change. Animating the path itself (its dash offset) had Reanimated
// hand the SVG its props again on every frame a list scrolled, and each time the SVG painted and uploaded a new bitmap.
const TICK = (
  <Svg width={CAP_SIZE} height={CAP_SIZE} viewBox="-60 -60 120 120">
    <Path d={CHECK} stroke="#ffffff" strokeWidth={STROKE} strokeLinecap="round" strokeLinejoin="round" fill="none" />
  </Svg>
);

/**
 * The box as it looks. Its owner handles the touches and says when it is `pressed`. `subject` is what it ticks: when a
 * recycled list row hands it another one, it shows that one's state at once instead of animating from the last.
 */
export function CheckboxMark({ checked, pressed, disabled, subject }: { checked: boolean; pressed?: boolean; disabled?: boolean; subject?: string }) {
  const dark = useColorScheme() === "dark";
  const { still } = useLook();
  const fill = useSharedValue(checked ? 1 : 0);
  const press = useSharedValue(0);
  const ticking = useRef(subject);

  useEffect(() => {
    const jump = still || ticking.current !== subject;
    ticking.current = subject;
    fill.value = jump ? (checked ? 1 : 0) : withSpring(checked ? 1 : 0, FILL);
  }, [checked, still, fill, subject]);
  useEffect(() => {
    press.value = still ? (pressed ? 1 : 0) : withSpring(pressed ? 1 : 0, GLASS_SPRING.press);
  }, [pressed, still, press]);

  const swell = useAnimatedStyle(() => ({ transform: [{ scale: 1 + (SWELL - 1) * press.value }] }));
  const filled = useAnimatedStyle(() => ({ opacity: Math.min(1, Math.max(0, fill.value)) }));
  // The tick draws itself in from the left: a window slides across it while the tick, inside, is held in place.
  const reveal = useAnimatedStyle(() => {
    const drawn = Math.min(1, Math.max(0, fill.value));
    const edge = TICK_START + (TICK_END - TICK_START) * drawn;
    return { opacity: drawn > 0.02 ? drawn : 0, transform: [{ translateX: edge - CAP_SIZE }] };
  });
  const hold = useAnimatedStyle(() => {
    const drawn = Math.min(1, Math.max(0, fill.value));
    return { transform: [{ translateX: CAP_SIZE - (TICK_START + (TICK_END - TICK_START) * drawn) }] };
  });

  return (
    <View style={[styles.mark, disabled && styles.off]} pointerEvents="none">
      <Animated.View style={[styles.cap, { boxShadow: dark ? "0px 3px 7px rgba(0,0,0,0.3)" : "0px 3px 7px rgba(0,0,0,0.1)" }, swell]}>
        <View style={styles.glass}>
          <View style={[StyleSheet.absoluteFill, { backgroundColor: dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.16)" }]} />
          <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: ACCENT }, filled]} />
          {/* The light the glass catches at the top, and the shade it keeps at the bottom. */}
          <LinearGradient
            colors={[dark ? "rgba(255,255,255,0.08)" : "rgba(255,255,255,0.05)", "rgba(255,255,255,0)", dark ? "rgba(255,255,255,0.04)" : "rgba(255,255,255,0.45)"]}
            locations={[0, 0.5, 1]}
            style={StyleSheet.absoluteFill}
          />
          <View style={[styles.rim, { borderColor: dark ? "rgba(255,255,255,0.2)" : "rgba(255,255,255,0.7)" }]} />
        </View>
        <Animated.View style={[styles.window, reveal]}>
          <Animated.View style={[StyleSheet.absoluteFill, hold]}>{TICK}</Animated.View>
        </Animated.View>
      </Animated.View>
    </View>
  );
}

export function Checkbox({
  label,
  checked,
  onChange,
  disabled,
  subject,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** What it ticks, in a list that recycles its rows (CheckboxMark). */
  subject?: string;
}) {
  const [pressed, setPressed] = useState(false);
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      onPress={() => onChange(!checked)}
      style={styles.target}
    >
      <CheckboxMark checked={checked} pressed={pressed} disabled={disabled} subject={subject} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  target: { width: TOUCH - 8, height: TOUCH, alignItems: "center", justifyContent: "center" },
  mark: { width: CAP_SIZE, height: CAP_SIZE },
  off: { opacity: 0.4 },
  cap: { width: CAP_SIZE, height: CAP_SIZE, borderRadius: CAP_SIZE * 0.3 },
  glass: { flex: 1, borderRadius: CAP_SIZE * 0.3, overflow: "hidden" },
  rim: { ...StyleSheet.absoluteFill, borderRadius: CAP_SIZE * 0.3, borderWidth: 1 },
  window: { ...StyleSheet.absoluteFill, overflow: "hidden" },
});

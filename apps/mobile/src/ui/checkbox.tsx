/**
 * The PC's checkbox (src/components/liquid-glass/controls/Checkbox.tsx), with its sizes and springs: a glass cap a
 * fifth larger than the box, a fill and a check stroke that draws itself in, and a cap that swells while pressed. The
 * cap is drawn, not refracted: at this size the PC's bend amounts to the box reaching the cap's edge.
 */
import { LinearGradient } from "expo-linear-gradient";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, useColorScheme, View } from "react-native";
import Animated, { useAnimatedProps, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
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
const CHECK_LENGTH = Math.hypot(19, 18) + Math.hypot(37, 40);
const ACCENT = "#3291FF";

const AnimatedPath = Animated.createAnimatedComponent(Path);

/** The box as it looks. Its owner handles the touches and says when it is `pressed`. */
export function CheckboxMark({ checked, pressed, disabled }: { checked: boolean; pressed?: boolean; disabled?: boolean }) {
  const dark = useColorScheme() === "dark";
  const { still } = useLook();
  const fill = useSharedValue(checked ? 1 : 0);
  const press = useSharedValue(0);

  useEffect(() => {
    fill.value = still ? (checked ? 1 : 0) : withSpring(checked ? 1 : 0, FILL);
  }, [checked, still, fill]);
  useEffect(() => {
    press.value = still ? (pressed ? 1 : 0) : withSpring(pressed ? 1 : 0, GLASS_SPRING.press);
  }, [pressed, still, press]);

  const swell = useAnimatedStyle(() => ({ transform: [{ scale: 1 + (SWELL - 1) * press.value }] }));
  const filled = useAnimatedStyle(() => ({ opacity: Math.min(1, Math.max(0, fill.value)) }));
  const stroke = useAnimatedProps(() => {
    const drawn = Math.min(1, Math.max(0, fill.value));
    return { strokeDashoffset: CHECK_LENGTH * (1 - drawn), opacity: drawn > 0.02 ? drawn : 0 };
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
        <Svg width={CAP_SIZE} height={CAP_SIZE} viewBox="-60 -60 120 120" style={StyleSheet.absoluteFill}>
          <AnimatedPath
            d={CHECK}
            stroke="#ffffff"
            strokeWidth={13}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
            strokeDasharray={[CHECK_LENGTH, CHECK_LENGTH]}
            animatedProps={stroke}
          />
        </Svg>
      </Animated.View>
    </View>
  );
}

export function Checkbox({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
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
      <CheckboxMark checked={checked} pressed={pressed} disabled={disabled} />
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
});

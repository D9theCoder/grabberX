import { StyleSheet, View } from "react-native";
import { useColors } from "./theme";

/** How far something is, from 0 to 1. Null keeps its place and shows nothing. */
export function ProgressRail({ label, fraction }: { label?: string; fraction: number | null }) {
  const colors = useColors();
  if (fraction === null) return <View style={styles.rail} />;
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: Math.floor(fraction * 100) }}
      style={[styles.rail, { backgroundColor: colors.line }]}
    >
      <View style={[styles.done, { width: `${fraction * 100}%`, backgroundColor: colors.accent }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  rail: { height: 6, borderRadius: 3, overflow: "hidden" },
  done: { height: 6, borderRadius: 3 },
});

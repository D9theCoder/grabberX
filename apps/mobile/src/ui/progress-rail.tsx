import { processColor, StyleSheet, View } from "react-native";
import { WaveProgressView } from "../../modules/system";
import { useLook } from "./look";
import { useColors, useMaterial } from "./theme";

/** How far something is, from 0 to 1. Null keeps its place and shows nothing. Material's is a wave. */
export function ProgressRail({ label, fraction }: { label?: string; fraction: number | null }) {
  const colors = useColors();
  const m = useMaterial();
  const { material } = useLook();
  const wavy = material && WaveProgressView !== null;
  const place = wavy ? styles.wave : styles.rail;
  if (fraction === null) return <View style={place} />;
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: Math.floor(fraction * 100) }}
      style={[place, !wavy && { backgroundColor: colors.line }]}
    >
      {wavy && WaveProgressView ? (
        <WaveProgressView fraction={fraction} tone={processColor(m.primary) as number} track={processColor(m.secondaryContainer) as number} style={styles.fill} />
      ) : (
        <View style={[styles.done, { width: `${fraction * 100}%`, backgroundColor: colors.accent }]} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  rail: { height: 6, borderRadius: 3, overflow: "hidden" },
  done: { height: 6, borderRadius: 3 },
  // The wave's line and its height either side.
  wave: { height: 12 },
  fill: { flex: 1 },
});

/** The native glass track with its lens, as the app's tab bar and Settings' sections draw it. */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { processColor, StyleSheet, useColorScheme, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { GlassTrackView } from "../../modules/liquid-glass";
import type { GlassTrackProps } from "../../modules/liquid-glass";
import { Backdrop, throughColor, TrackLens, useHybrid } from "./glass";
import { useGlassSettings, useLook } from "./look";
import { bars, useColors } from "./theme";

export const LENS_HEIGHT = bars.floatingTabs;
/** Between the capsule and the pill on the current option. */
export const LENS_INSET = 4;
export const LENS_ITEM = LENS_HEIGHT - 2 * LENS_INSET;

/** What lies beneath the chosen option of a track whose capsule is glass itself (`glass-tabs.tsx`). */
export function usePressedInto() {
  const dark = useColorScheme() === "dark";
  // Liquid clear glass over a pure black page would swallow a black shade, so dark Liquid lifts the pill instead.
  if (!useHybrid()) return dark ? "rgba(255,255,255,0.16)" : "rgba(0,0,0,0.075)";
  return dark ? "rgba(0,0,0,0.34)" : "rgba(0,0,0,0.075)";
}

export function useLensColors() {
  const colors = useColors();
  const { tabColor } = useGlassSettings();
  const pressed = usePressedInto();
  // Hybrid/Frosted tabs keep every word in the text colour, and only the shade beneath says which is chosen.
  // Liquid floating tabs also sit on a glass capsule, so their resting pill uses the translucent shade instead of
  // opaque white (which vanishes on a white page) while keeping the accent colour on the chosen tab.
  // The lens marks the chosen one, so its words stay plain ink in every kind of glass.
  return { selected: tabColor ?? colors.ink, pill: pressed };
}

export function LensTrack({
  entries,
  slot,
  itemStyle,
  children,
  ...track
}: {
  /** What each option draws, in the colour given, in the copies the lens looks at. */
  entries: ReadonlyArray<{ key: string; current: boolean; draw: (color: string) => ReactNode }>;
  slot: number;
  itemStyle: StyleProp<ViewStyle>;
  /** The options themselves, which take the touches. */
  children: ReactNode;
} & Pick<GlassTrackProps, "index" | "dragging" | "lit" | "onPick">) {
  const colors = useColors();
  const { still } = useLook();
  const { selected, pill } = useLensColors();
  const spots = useMemo(() => entries.flatMap((_, at) => [at * slot, slot]), [entries.length, slot]);
  if (!GlassTrackView) return <View style={styles.row}>{children}</View>;

  // What the lens bends beneath it while it moves or is held.
  const copy = (colorOf: (current: boolean) => string) => (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Backdrop active ghost="back" style={[StyleSheet.absoluteFill, styles.row]}>
        {entries.map((entry) => (
          <View key={entry.key} style={[itemStyle, { width: slot }]}>
            {entry.draw(colorOf(entry.current))}
          </View>
        ))}
      </Backdrop>
    </View>
  );
  return (
    <GlassTrackView
      {...track}
      style={styles.row}
      spots={spots}
      optionTop={0}
      optionHeight={LENS_ITEM}
      highlight={processColor(pill) as number}
      overGlass
      still={still}
    >
      <View style={styles.row}>{children}</View>
      {copy((current) => (current ? selected : throughColor(colors.ink, selected, colors.fill, colors.paper)))}
      <TrackLens color={pill} overGlass />
    </GlassTrackView>
  );
}

const styles = StyleSheet.create({ row: { flex: 1, flexDirection: "row" } });

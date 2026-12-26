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

/** What lies beneath the chosen option of a track of Hybrid glass (glass-tabs.tsx). */
export const usePressedInto = () => (useColorScheme() === "dark" ? "rgba(0,0,0,0.34)" : "rgba(0,0,0,0.075)");

export function useLensColors() {
  const colors = useColors();
  const dark = useColorScheme() === "dark";
  const { tabColor } = useGlassSettings();
  const pressed = usePressedInto();
  // The PC's tabs of Hybrid glass keep every word in the text colour, and only the shade beneath says which is chosen.
  if (useHybrid()) return { selected: tabColor ?? colors.ink, pill: pressed };
  // Darker than a segmented control's: the word on this pill is in the accent, which the lighter grey swallows.
  return { selected: tabColor ?? colors.accent, pill: dark ? "#3a3a3c" : colors.segment };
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
  const hybrid = useHybrid();
  const { selected, pill } = useLensColors();
  const spots = useMemo(() => entries.flatMap((_, at) => [at * slot, slot]), [entries.length, slot]);
  if (!GlassTrackView) return <View style={styles.row}>{children}</View>;

  // What the lens shows beneath it, and what lies on its frosted pill: the same options, in other colours.
  const copies = (colorOf: (current: boolean) => string, ghost: "back" | "front") => (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Backdrop active ghost={ghost} style={[StyleSheet.absoluteFill, styles.row]}>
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
      overGlass={hybrid}
      still={still}
    >
      <View style={styles.row}>{children}</View>
      {copies((current) => (current ? selected : throughColor(colors.ink, selected, colors.fill, colors.paper)), "back")}
      {hybrid ? null : copies(() => selected, "front")}
      <TrackLens color={pill} overGlass={hybrid} />
    </GlassTrackView>
  );
}

const styles = StyleSheet.create({ row: { flex: 1, flexDirection: "row" } });

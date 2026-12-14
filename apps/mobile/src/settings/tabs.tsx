/**
 * Settings' sections, as the PC's tabs: an icon over a word. They sit at the bottom of the screen, where the app's own
 * tabs are on other screens, so a thumb reaches them. In Liquid Glass it is a floating capsule whose lens slides to the
 * section chosen, the same native track as the app's tab bar and the button groups.
 */
import type { ComponentType } from "react";
import { Pressable, processColor, StyleSheet, useColorScheme, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GlassTrackView } from "../../modules/liquid-glass";
import { Backdrop, Glass, GlassRow, throughColor, TrackLens, useRealGlass } from "../ui/glass";
import type { IconProps } from "../ui/icons";
import { useGlassSettings, useLook } from "../ui/look";
import { Text } from "../ui/text";
import { bars, space, useColors } from "../ui/theme";

export interface SettingsTab<Id extends string> {
  id: Id;
  label: string;
  Icon: ComponentType<IconProps>;
}

const HEIGHT = bars.floatingTabs;
/** Between the capsule and the pill on the current section. */
const INSET = 4;

export function SettingsTabs<Id extends string>({
  tabs,
  current,
  onChange,
}: {
  tabs: ReadonlyArray<SettingsTab<Id>>;
  current: Id;
  onChange: (id: Id) => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const { glass, still } = useLook();
  const real = useRealGlass();
  const settings = useGlassSettings();
  const dark = useColorScheme() === "dark";
  const index = Math.max(0, tabs.findIndex((tab) => tab.id === current));

  if (!glass) {
    return (
      <View accessibilityRole="tablist" style={[styles.dock, styles.bar, { backgroundColor: colors.paper, borderTopColor: colors.line, paddingBottom: insets.bottom }]}>
        {tabs.map(({ id, label, Icon }) => {
          const on = id === current;
          const color = on ? colors.accent : colors.ink2;
          return (
            <Pressable
              key={id}
              accessibilityRole="tab"
              accessibilityLabel={label}
              accessibilityState={{ selected: on }}
              onPress={() => onChange(id)}
              style={styles.flat}
            >
              <Icon color={color} size={20} />
              <Label text={label} color={color} />
            </Pressable>
          );
        })}
      </View>
    );
  }

  const selected = settings.tabColor ?? colors.accent;
  // As the tab bar's: the word on the pill is in the accent, which a lighter grey swallows.
  const pillColor = dark ? "#3a3a3c" : colors.segment;
  const full = window.width - 2 * space.screen;
  const slot = (full - 2 * INSET) / Math.max(1, tabs.length);
  const spots = tabs.flatMap((_, at) => [at * slot, slot]);
  const lensed = real && GlassTrackView !== null;

  const items = tabs.map(({ id, label, Icon }, at) => {
    const on = id === current;
    const color = on ? selected : colors.ink;
    return (
      <Pressable
        key={id}
        accessibilityRole="tab"
        accessibilityLabel={label}
        accessibilityState={{ selected: on }}
        onPress={() => onChange(id)}
        style={[styles.item, { width: slot }, !lensed && at === index && { backgroundColor: pillColor, borderRadius: (HEIGHT - 2 * INSET) / 2 }]}
      >
        <Icon color={color} size={20} />
        <Label text={label} color={color} />
      </Pressable>
    );
  });

  // What the lens shows beneath it, and what lies on its frosted pill: the same sections, in other colours.
  const copies = (colorOf: (on: boolean) => string, ghost: "back" | "front") => (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Backdrop active ghost={ghost} style={[StyleSheet.absoluteFill, styles.row]}>
        {tabs.map(({ id, label, Icon }) => {
          const color = colorOf(id === current);
          return (
            <View key={id} style={[styles.item, { width: slot }]}>
              <Icon color={color} size={20} />
              <Label text={label} color={color} />
            </View>
          );
        })}
      </Backdrop>
    </View>
  );

  return (
    <GlassRow>
      <View style={[styles.dock, styles.floating, { paddingBottom: insets.bottom + space.small }]} pointerEvents="box-none">
        <Glass radius={HEIGHT / 2} style={[styles.capsule, { width: full }]}>
          <View accessibilityRole="tablist" style={[styles.window, lensed && styles.open]}>
            {lensed && GlassTrackView ? (
              <GlassTrackView
                style={styles.row}
                spots={spots}
                index={index}
                optionTop={0}
                optionHeight={HEIGHT - 2 * INSET}
                highlight={processColor(pillColor) as number}
                still={still}
                onPick={(event) => {
                  const tab = tabs[event.nativeEvent.index];
                  if (tab) onChange(tab.id);
                }}
              >
                <View style={styles.row}>{items}</View>
                {copies((on) => (on ? selected : throughColor(colors.ink, selected, colors.fill, colors.paper)), "back")}
                {copies(() => selected, "front")}
                <TrackLens color={pillColor} />
              </GlassTrackView>
            ) : (
              <View style={styles.row}>{items}</View>
            )}
          </View>
        </Glass>
      </View>
    </GlassRow>
  );
}

function Label({ text, color }: { text: string; color: string }) {
  return (
    <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.2} style={[styles.label, { color }]}>
      {text}
    </Text>
  );
}

const styles = StyleSheet.create({
  dock: { position: "absolute", left: 0, right: 0, bottom: 0 },
  bar: { flexDirection: "row", borderTopWidth: StyleSheet.hairlineWidth },
  flat: { flex: 1, minHeight: bars.tabs, alignItems: "center", justifyContent: "center", gap: 2, paddingHorizontal: 1 },
  floating: { alignItems: "center" },
  capsule: { height: HEIGHT },
  window: { flex: 1, margin: INSET, borderRadius: (HEIGHT - 2 * INSET) / 2, overflow: "hidden" },
  // The lens swells past the capsule's edge.
  open: { overflow: "visible" },
  row: { flex: 1, flexDirection: "row" },
  item: { height: HEIGHT - 2 * INSET, alignItems: "center", justifyContent: "center", gap: 2, paddingHorizontal: 1 },
  label: { fontSize: 11, lineHeight: 14, fontWeight: "500" },
});

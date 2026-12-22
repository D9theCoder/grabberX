/**
 * Settings' sections, as the PC's tabs: an icon over a word. They sit at the bottom of the screen, where the app's own
 * tabs are on other screens, so a thumb reaches them. In Liquid Glass it is a floating capsule whose lens slides to the
 * section chosen, the same native track as the app's tab bar and the button groups.
 */
import type { ComponentType } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Glass, GlassRow, useRealGlass } from "../ui/glass";
import type { IconProps } from "../ui/icons";
import { LENS_HEIGHT as HEIGHT, LENS_INSET as INSET, LENS_ITEM, LensTrack, useLensColors } from "../ui/lens-track";
import { useLook } from "../ui/look";
import { MaterialNavBar } from "../ui/material";
import { Text } from "../ui/text";
import { bars, space, useColors } from "../ui/theme";

export interface SettingsTab<Id extends string> {
  id: Id;
  label: string;
  Icon: ComponentType<IconProps>;
}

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
  const { glass, material } = useLook();
  const lensed = useRealGlass();
  const { selected, pill } = useLensColors();
  const index = Math.max(0, tabs.findIndex((tab) => tab.id === current));

  if (material) {
    // Material's navigation bar, as the app's own tabs are drawn in this look.
    return (
      <MaterialNavBar
        style={styles.dock}
        items={tabs.map(({ id, label, Icon }) => ({ key: id, label, current: id === current, icon: (color) => <Icon color={color} />, onPress: () => onChange(id) }))}
      />
    );
  }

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

  const full = window.width - 2 * space.screen;
  const slot = (full - 2 * INSET) / Math.max(1, tabs.length);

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
        style={[styles.item, { width: slot }, !lensed && at === index && { backgroundColor: pill, borderRadius: LENS_ITEM / 2 }]}
      >
        <Icon color={color} size={20} />
        <Label text={label} color={color} />
      </Pressable>
    );
  });

  return (
    <GlassRow>
      <View style={[styles.dock, styles.floating, { paddingBottom: insets.bottom + space.small }]} pointerEvents="box-none">
        <Glass radius={HEIGHT / 2} style={[styles.capsule, { width: full }]}>
          <View accessibilityRole="tablist" style={[styles.window, lensed && styles.open]}>
            {lensed ? (
              <LensTrack
                // Drawn anew when a section comes or goes with the PC, so the lens doesn't slide to where it was.
                key={tabs.length}
                entries={tabs.map(({ id, label, Icon }) => ({
                  key: id,
                  current: id === current,
                  draw: (color) => (
                    <>
                      <Icon color={color} size={20} />
                      <Label text={label} color={color} />
                    </>
                  ),
                }))}
                slot={slot}
                itemStyle={styles.item}
                index={index}
                onPick={(event) => {
                  const tab = tabs[event.nativeEvent.index];
                  if (tab) onChange(tab.id);
                }}
              >
                {items}
              </LensTrack>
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
  window: { flex: 1, margin: INSET, borderRadius: LENS_ITEM / 2, overflow: "hidden" },
  // The lens swells past the capsule's edge.
  open: { overflow: "visible" },
  row: { flex: 1, flexDirection: "row" },
  item: { height: LENS_ITEM, alignItems: "center", justifyContent: "center", gap: 2, paddingHorizontal: 1 },
  label: { fontSize: 11, lineHeight: 14, fontWeight: "500" },
});

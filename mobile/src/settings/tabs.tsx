/** Settings' tabs across the top, as the PC's: an icon over a word, the current one filled. */
import type { ComponentType } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { IconProps } from "../ui/icons";
import { useLook } from "../ui/look";
import { Text } from "../ui/text";
import { radius, space, useColors } from "../ui/theme";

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
  const { glass } = useLook();
  return (
    <View
      accessibilityRole="tablist"
      style={[styles.strip, glass ? [styles.capsule, { backgroundColor: colors.sunken }] : [styles.bar, { borderBottomColor: colors.line }]]}
    >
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
            style={[styles.tab, glass ? styles.round : styles.square, on && { backgroundColor: glass ? colors.segment : colors.fill }]}
          >
            <Icon color={color} size={20} />
            <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.2} style={[styles.label, { color }]}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  strip: { flexDirection: "row" },
  bar: { paddingHorizontal: space.tight, paddingBottom: space.tight, borderBottomWidth: StyleSheet.hairlineWidth },
  capsule: { marginHorizontal: space.medium, marginBottom: space.tight, padding: space.tight, borderRadius: 30 },
  tab: { flex: 1, minHeight: 52, alignItems: "center", justifyContent: "center", gap: 2, paddingHorizontal: 1 },
  square: { borderRadius: radius.small },
  round: { borderRadius: 26 },
  label: { fontSize: 11, lineHeight: 14, fontWeight: "500" },
});

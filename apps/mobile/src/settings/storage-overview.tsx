import { StyleSheet, useColorScheme, View } from "react-native";
import { formatBytes } from "@grabberx/shared/lib/format";
import { storageParts, totalBytes } from "@grabberx/shared/lib/storage";
import { Group } from "../ui/group";
import { Text } from "../ui/text";
import { space, type, useColors, useShape } from "../ui/theme";

/** All that is stored in one number and one bar. Every name has its place from the start, so sizes that arrive move nothing. */
export function StorageOverview({ items, read, where, free, footer }: { items: readonly { label: string; bytes: number }[]; read: boolean; where: string; free: number | null; footer?: string }) {
  const colors = useColors();
  const shape = useShape();
  const dark = useColorScheme() === "dark";
  const parts = storageParts(items);
  return (
    <Group footer={footer}>
      <View style={[styles.box, { paddingHorizontal: shape.rowPadding }]}>
        <View>
          <Text accessibilityRole="header" numberOfLines={1} style={[type.display, styles.numbers, { color: colors.ink }]}>
            {read ? formatBytes(totalBytes(items)) : "…"}
          </Text>
          <Text style={[type.small, styles.numbers, { color: colors.ink2 }]}>
            {read ? `Used on ${where}${free === null ? "" : ` · ${formatBytes(free)} free`}` : "Reading sizes…"}
          </Text>
        </View>
        <View importantForAccessibility="no-hide-descendants" style={[styles.bar, { backgroundColor: colors.fill }]}>
          {parts.map((part) => (
            <View key={part.label} style={{ flexGrow: part.share, flexBasis: 0, minWidth: 4, backgroundColor: dark ? part.dark : part.light }} />
          ))}
        </View>
        <View style={styles.legend}>
          {items.map(({ label }) => {
            const part = parts.find((entry) => entry.label === label);
            return (
              <View key={label} style={[styles.name, read && !part && styles.empty]}>
                <View style={[styles.dot, { backgroundColor: part ? (dark ? part.dark : part.light) : colors.ink3 }]} />
                <Text numberOfLines={1} style={[type.small, styles.label, { color: colors.ink2 }]}>
                  {label}
                </Text>
              </View>
            );
          })}
        </View>
      </View>
    </Group>
  );
}

const styles = StyleSheet.create({
  box: { paddingVertical: space.medium, gap: space.medium },
  numbers: { fontVariant: ["tabular-nums"] },
  bar: { height: 10, borderRadius: 5, flexDirection: "row", gap: 2, overflow: "hidden" },
  legend: { flexDirection: "row", flexWrap: "wrap", rowGap: space.tight },
  name: { width: "50%", flexDirection: "row", alignItems: "center", gap: 6, paddingRight: space.small },
  empty: { opacity: 0.5 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  label: { flexShrink: 1 },
});

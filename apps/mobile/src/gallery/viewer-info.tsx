import { Linking, StyleSheet, View } from "react-native";
import { MONTH_NAMES } from "@grabberx/shared/gallery/sections";
import type { ViewerFile } from "@grabberx/shared/gallery/sections";
import { formatBytes } from "@grabberx/shared/lib/format";
import { postInfoOf } from "@grabberx/shared/lib/post-info";
import { counted } from "../core/look";
import { ExternalIcon } from "../ui/icons";
import { PressScale } from "../ui/motion";
import { Text } from "../ui/text";
import { space, TOUCH, type, useColors } from "../ui/theme";

const dateOf = (file: ViewerFile) => postInfoOf(file.item.name, file.site)?.date ?? new Date(file.item.mtimeMs);
const two = (value: number) => String(value).padStart(2, "0");
// By hand, not `toLocaleTimeString`: on Android that goes through Java, and the title is made on every redraw.
const timeOf = (date: Date) => `${two(date.getHours())}:${two(date.getMinutes())}`;
const dayOf = (date: Date) => `${date.getDate()} ${MONTH_NAMES[date.getMonth()]}`;

export function viewerTitle(file: ViewerFile): { day: string; sub: string } {
  const date = dateOf(file);
  const year = date.getFullYear() === new Date().getFullYear() ? "" : ` ${date.getFullYear()}`;
  const part = file.parts > 1 ? `, ${file.part + 1} of ${file.parts}` : "";
  return { day: `${dayOf(date)}${year}`, sub: `${timeOf(date)}${part}` };
}

export function ViewerDetails({ file, size }: { file: ViewerFile; size: { width: number; height: number } | null }) {
  const colors = useColors();
  const date = dateOf(file);
  const url = postInfoOf(file.item.name, file.site)?.url;
  const rows: [string, string][] = [
    ["Account", file.account],
    ["Post", `${file.part + 1} of ${counted(file.parts, "file")}`],
    ...(size ? [["Dimensions", `${size.width} × ${size.height}`] as [string, string]] : []),
    ["Size", formatBytes(file.item.size)],
    ["File", file.item.name],
  ];
  return (
    <View style={styles.details}>
      <Text style={[type.title, { color: colors.ink }]}>
        {dayOf(date)} {date.getFullYear()}, {timeOf(date)}
      </Text>
      <View style={styles.rows}>
        {rows.map(([name, value]) => (
          <View key={name} style={styles.row}>
            <Text style={[type.small, styles.name, { color: colors.ink2 }]}>{name}</Text>
            <Text selectable style={[type.small, styles.value, { color: colors.ink }, name === "File" && styles.mono]}>
              {value}
            </Text>
          </View>
        ))}
      </View>
      {url ? (
        <PressScale accessibilityRole="link" to={1} dim={0.5} onPress={() => void Linking.openURL(url)} style={styles.link}>
          <Text style={[type.body, { color: colors.accent }]}>Open the post</Text>
          <ExternalIcon color={colors.accent} size={16} />
        </PressScale>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  details: { paddingHorizontal: space.screen, paddingBottom: space.medium, gap: 10 },
  rows: { gap: 6 },
  row: { flexDirection: "row", gap: space.screen },
  name: { width: 84 },
  value: { flex: 1, fontVariant: ["tabular-nums"] },
  mono: { fontFamily: "monospace" },
  link: { flexDirection: "row", alignItems: "center", gap: space.tight, alignSelf: "flex-start", minHeight: TOUCH },
});

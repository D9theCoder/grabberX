import { memo } from "react";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { GridTile } from "@/components/gallery/sections";
import type { OfflineIndexFile } from "@/lib/offline";
import { formatDuration } from "@/lib/post-info";
import { CheckIcon, PlayIcon, StackIcon, StarIcon } from "../ui/icons";
import { useLook } from "../ui/look";
import { ON_STAGE, useColors, useShape } from "../ui/theme";
import { Thumb } from "./thumb";

export const GAP = 2;
export const MONTH_HEIGHT = 44;

export const tileSize = (width: number, columns: number) => (width - GAP * (columns - 1)) / columns;

/** One line of the grid. */
export function TileRow({ children }: { children: ReactNode }) {
  return <View style={styles.row}>{children}</View>;
}

export const Tile = memo(function Tile({
  tile,
  file,
  index,
  size,
  favorite,
  selecting,
  selected,
  holding,
  onPress,
}: {
  tile: GridTile;
  file: OfflineIndexFile;
  index: number;
  size: number;
  favorite: boolean;
  selecting?: boolean;
  selected?: boolean;
  holding?: boolean;
  onPress: (index: number) => void;
}) {
  const colors = useColors();
  const { glass } = useLook();
  const badge = [styles.badge, { borderRadius: useShape().badge }];
  const parts = tile.post.items.length;
  const video = file.kind === "video";
  return (
    <Pressable
      accessibilityRole={selecting ? "checkbox" : "imagebutton"}
      accessibilityState={selecting ? { checked: selected } : undefined}
      accessibilityLabel={`${video ? "Video" : "Photo"} ${file.filename}${parts > 1 ? `, ${parts} files` : ""}${favorite ? ", favorite" : ""}`}
      onPress={() => onPress(index)}
      style={({ pressed }) => [
        { width: size, height: size, backgroundColor: colors.sunken },
        pressed && !selecting && { opacity: 0.7 },
        holding && { transform: [{ scale: 0.95 }] },
      ]}
    >
      <View style={[StyleSheet.absoluteFill, selected && !glass && [styles.chosen, { borderColor: colors.accent }]]}>
        <Thumb file={file} />
      </View>
      {/* Liquid Glass leaves a chosen picture its size and washes it out under the mark. */}
      {selected && glass ? <View style={[StyleSheet.absoluteFill, styles.washed]} /> : null}
      {parts > 1 ? (
        <View style={[badge, styles.topRight]}>
          <StackIcon color={ON_STAGE} size={12} />
          <Text style={styles.badgeText}>{parts}</Text>
        </View>
      ) : null}
      {favorite ? (
        <View style={[badge, styles.bottomLeft]}>
          <StarIcon color={ON_STAGE} size={11} filled />
        </View>
      ) : null}
      {selected ? (
        <View style={[styles.check, { backgroundColor: colors.accent }]}>
          <CheckIcon color={colors.onAccent} size={16} />
        </View>
      ) : video ? (
        <View style={[badge, styles.bottomRight]}>
          <PlayIcon color={ON_STAGE} size={11} />
          {file.duration ? <Text style={styles.badgeText}>{formatDuration(file.duration)}</Text> : null}
        </View>
      ) : null}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: GAP, marginBottom: GAP },
  badge: { position: "absolute", flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 5, height: 18, backgroundColor: "rgba(14,14,14,0.75)" },
  badgeText: { color: ON_STAGE, fontSize: 11, fontVariant: ["tabular-nums"] },
  topRight: { top: 4, right: 4 },
  bottomRight: { bottom: 4, right: 4 },
  bottomLeft: { bottom: 4, left: 4 },
  washed: { backgroundColor: "rgba(255,255,255,0.3)" },
  chosen: { transform: [{ scale: 0.9 }], borderWidth: 2, overflow: "hidden" },
  check: { position: "absolute", right: 6, bottom: 6, width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", borderWidth: 1.5, borderColor: "#fff" },
});

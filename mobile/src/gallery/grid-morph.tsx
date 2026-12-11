/**
 * The grid between two column counts, drawn over the list while a pinch lasts. Only the pictures that are on screen
 * are here, each laid out once at the size it started with, which is the size the phone already has it decoded at,
 * and moved by transforms from one value. Nothing renders again while the fingers move.
 */
import { useEffect } from "react";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import { fileIdOf } from "@/components/gallery/sections";
import { between } from "../core/grid-geometry";
import type { MorphMonth, MorphTile } from "../core/grid-geometry";
import type { OfflineIndexFile } from "@/lib/offline";
import { useColors } from "../ui/theme";
import { Thumb } from "./thumb";
import type { Morph } from "./use-grid";

export function GridMorph({
  morph,
  header,
  renderMonth,
}: {
  morph: Morph & { level: SharedValue<number>; veil: SharedValue<number> };
  /** What the list has above its first row. */
  header: ReactNode;
  renderMonth: (row: MorphMonth["row"]) => ReactNode;
}) {
  const { paper, sunken } = useColors();
  const { level, veil, offsets, sizes, start, view, pinned } = morph;
  const shown = useAnimatedStyle(() => ({ opacity: veil.value }));
  const title = useAnimatedStyle(() => ({ transform: [{ translateY: -between(offsets, level.value) }] }));

  // Not before the pictures have had a frame to draw themselves; until then the list underneath is stretched.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      veil.value = 1;
    });
    return () => cancelAnimationFrame(frame);
  }, [morph.id, veil]);

  return (
    <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: paper }, shown]} pointerEvents="none">
      <Animated.View style={[styles.across, title]}>{header}</Animated.View>
      {morph.months.map((month) => (
        <Month key={month.row.key} y={month.y} level={level}>
          {renderMonth(month.row)}
        </Month>
      ))}
      {morph.tiles.map((entry) => {
        const file = view.source.get(fileIdOf(entry.tile.account, entry.tile.post.items[0]!.path))!;
        return <Moving key={file.id} entry={entry} file={file} sizes={sizes} base={sizes[start]!} level={level} color={sunken} />;
      })}
      {pinned ? <View style={styles.across}>{renderMonth(pinned)}</View> : null}
    </Animated.View>
  );
}

function Month({ y, level, children }: { y: number[]; level: SharedValue<number>; children: ReactNode }) {
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: between(y, level.value) }] }));
  return <Animated.View style={[styles.across, style]}>{children}</Animated.View>;
}

function Moving({
  entry,
  file,
  sizes,
  base,
  level,
  color,
}: {
  entry: MorphTile;
  file: OfflineIndexFile;
  sizes: number[];
  base: number;
  level: SharedValue<number>;
  color: string;
}) {
  const { x, y } = entry;
  const style = useAnimatedStyle(() => {
    const size = between(sizes, level.value);
    // Scaled about its middle, so its corner is put right by half of what it grew.
    const grown = (size - base) / 2;
    return {
      transform: [{ translateX: between(x, level.value) + grown }, { translateY: between(y, level.value) + grown }, { scale: size / base }],
    };
  });
  return (
    <Animated.View style={[styles.tile, { width: base, height: base, backgroundColor: color }, style]}>
      <Thumb file={file} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  across: { position: "absolute", top: 0, left: 0, right: 0 },
  tile: { position: "absolute", top: 0, left: 0, overflow: "hidden" },
});

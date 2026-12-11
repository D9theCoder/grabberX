import { memo, useEffect } from "react";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, { Easing, FadeIn, FadeOut, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import type { GridTile } from "@/components/gallery/sections";
import type { OfflineIndexFile } from "@/lib/offline";
import { formatDuration } from "@/lib/post-info";
import { useAway } from "../ui/flight";
import { CheckIcon, StackIcon, StarIcon } from "../ui/icons";
import { useLook } from "../ui/look";
import { EASE_OUT, FAST, Pop } from "../ui/motion";
import { Text } from "../ui/text";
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
  const away = useAway(file.id);

  // Held, it sinks slowly for as long as a hold takes; chosen, the picture steps back from its edges.
  const held = useSharedValue(1);
  const picture = useSharedValue(selected && !glass ? 0.9 : 1);
  useEffect(() => {
    held.value = withTiming(holding ? 0.96 : 1, holding ? { duration: 400, easing: Easing.linear } : FAST);
  }, [holding, held]);
  useEffect(() => {
    picture.value = withTiming(selected && !glass ? 0.9 : 1, { duration: 200, easing: EASE_OUT });
  }, [selected, glass, picture]);
  const sink = useAnimatedStyle(() => ({ transform: [{ scale: held.value }] }));
  const shrink = useAnimatedStyle(() => ({ transform: [{ scale: picture.value }] }));

  return (
    <Pressable
      accessibilityRole={selecting ? "checkbox" : "imagebutton"}
      accessibilityState={selecting ? { checked: selected } : undefined}
      accessibilityLabel={`${video ? "Video" : "Photo"} ${file.filename}${parts > 1 ? `, ${parts} files` : ""}${favorite ? ", favorite" : ""}`}
      onPress={() => onPress(index)}
      style={{ width: size, height: size }}
    >
      <Animated.View style={[StyleSheet.absoluteFill, styles.clip, { backgroundColor: colors.sunken }, sink, away && styles.away]}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.clip, shrink]}>
          <Thumb file={file} />
        </Animated.View>
        {selected ? <Animated.View entering={FadeIn.duration(120)} exiting={FadeOut.duration(120)} style={[StyleSheet.absoluteFill, styles.washed]} /> : null}
        {selecting ? (
          <Animated.View
            entering={FadeIn.duration(120)}
            style={[styles.check, { backgroundColor: selected ? colors.accent : "rgba(14,14,14,0.25)" }]}
          >
            <Pop key={file.id} on={Boolean(selected)}>
              <CheckIcon color={selected ? colors.onAccent : "transparent"} size={16} />
            </Pop>
          </Animated.View>
        ) : null}
        {parts > 1 ? (
          <View style={[badge, styles.topRight]}>
            <StackIcon color={ON_STAGE} size={12} />
            <Text style={styles.badgeText}>{parts}</Text>
          </View>
        ) : null}
        {video && !selecting ? (
          <View style={[badge, styles.bottomRight]}>
            <Text style={styles.badgeText}>{file.duration ? formatDuration(file.duration) : "Video"}</Text>
          </View>
        ) : null}
        {/* Always there, so it can pop when the star is set; keyed, so a recycled tile doesn't pop on scroll. */}
        <Pop key={`star ${file.id}`} on={favorite} style={[badge, styles.bottomLeft, !favorite && styles.away]}>
          <StarIcon color={ON_STAGE} size={12} filled />
        </Pop>
      </Animated.View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: GAP, marginBottom: GAP },
  clip: { overflow: "hidden" },
  away: { opacity: 0 },
  badge: { position: "absolute", flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 5, height: 18, backgroundColor: "rgba(14,14,14,0.75)" },
  badgeText: { color: ON_STAGE, fontSize: 11, fontVariant: ["tabular-nums"] },
  topRight: { top: 4, right: 4 },
  bottomRight: { bottom: 4, right: 4 },
  bottomLeft: { bottom: 4, left: 4 },
  washed: { backgroundColor: "rgba(252,252,252,0.25)" },
  check: { position: "absolute", right: 6, bottom: 6, width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", borderWidth: 1.5, borderColor: ON_STAGE },
});

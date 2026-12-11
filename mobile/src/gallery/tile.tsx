import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, { Easing, FadeIn, FadeOut, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import type { GridTile } from "@/components/gallery/sections";
import type { OfflineIndexFile } from "@/lib/offline";
import { formatDuration } from "@/lib/post-info";
import { GAP } from "../core/grid-geometry";
import { useAway } from "../ui/flight";
import { CheckIcon, StackIcon, StarIcon } from "../ui/icons";
import { useLook } from "../ui/look";
import { EASE_OUT, Pop, SPRING } from "../ui/motion";
import { Text } from "../ui/text";
import { ON_STAGE, useColors, useShape } from "../ui/theme";
import { Thumb } from "./thumb";

export { MONTH_HEIGHT } from "../core/grid-geometry";

/** One line of the grid. */
export function TileRow({ children }: { children: ReactNode }) {
  return <View style={styles.row}>{children}</View>;
}

/** What a tile takes from the theme. The grid reads it once, so forty tiles don't each subscribe to it. */
export interface TileSkin {
  glass: boolean;
  sunken: string;
  accent: string;
  onAccent: string;
  badgeRadius: number;
}

export function useTileSkin(): TileSkin {
  const { sunken, accent, onAccent } = useColors();
  const { glass } = useLook();
  const badgeRadius = useShape().badge;
  return useMemo(() => ({ glass, sunken, accent, onAccent, badgeRadius }), [glass, sunken, accent, onAccent, badgeRadius]);
}

/**
 * Scrolling mounts and recycles these by the dozen, so a tile that is only being looked at holds nothing that moves:
 * `Choosing` is mounted while one is held or items are being chosen.
 */
export const Tile = memo(function Tile({
  tile,
  file,
  index,
  size,
  skin,
  favorite,
  selecting = false,
  selected = false,
  holding = false,
  onPress,
  onPressIn,
}: {
  tile: GridTile;
  file: OfflineIndexFile;
  index: number;
  size: number;
  skin: TileSkin;
  favorite: boolean;
  selecting?: boolean;
  selected?: boolean;
  holding?: boolean;
  onPress: (index: number) => void;
  onPressIn?: (index: number) => void;
}) {
  const parts = tile.post.items.length;
  const video = file.kind === "video";
  const away = useAway(file.id);
  const press = useCallback(() => onPress(index), [onPress, index]);
  const pressIn = useCallback(() => onPressIn?.(index), [onPressIn, index]);
  const starred = useJustStarred(file.id, favorite);
  const badge = [styles.badge, { borderRadius: skin.badgeRadius }];

  return (
    <Pressable
      accessibilityRole={selecting ? "checkbox" : "imagebutton"}
      accessibilityState={selecting ? { checked: selected } : undefined}
      accessibilityLabel={`${video ? "Video" : "Photo"} ${file.filename}${parts > 1 ? `, ${parts} files` : ""}${favorite ? ", favorite" : ""}`}
      onPress={press}
      onPressIn={pressIn}
      style={{ width: size, height: size }}
    >
      <View style={[styles.picture, { backgroundColor: skin.sunken }, away && styles.away]}>
        <Thumb file={file} />
        {selecting || holding ? (
          <Choosing id={file.id} size={size} skin={skin} selecting={selecting} selected={selected} holding={holding} />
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
        {favorite ? (
          starred ? (
            <Animated.View entering={popIn} style={[badge, styles.bottomLeft]}>
              <StarIcon color={ON_STAGE} size={12} filled />
            </Animated.View>
          ) : (
            <View style={[badge, styles.bottomLeft]}>
              <StarIcon color={ON_STAGE} size={12} filled />
            </View>
          )
        ) : null}
      </View>
    </Pressable>
  );
});

/** Whether the star was set on the file this tile was already showing. One recycled onto a favorite must not pop. */
function useJustStarred(id: string, favorite: boolean): boolean {
  const last = useRef({ id, favorite, just: false });
  if (last.current.id !== id || last.current.favorite !== favorite) {
    last.current = { id, favorite, just: favorite && last.current.id === id };
  }
  return last.current.just;
}

function popIn() {
  "worklet";
  return { initialValues: { transform: [{ scale: 0.6 }] }, animations: { transform: [{ scale: withSpring(1, SPRING.pop) }] } };
}

// How much of each edge the picture gives up, as a share of the tile: held it sinks a little, chosen it steps back.
const HELD = 0.02;
const CHOSEN = 0.05;
// It sinks slowly, for as long as a hold takes.
const SINK = { duration: 400, easing: Easing.linear };
const STEP_BACK = { duration: 200, easing: EASE_OUT };

/**
 * Everything that moves on a tile. It lies over the picture instead of wrapping it, so the picture isn't loaded again
 * when this comes and goes. The edges are a frame in the background colour that scales in from outside the tile.
 */
function Choosing({
  id,
  size,
  skin,
  selecting,
  selected,
  holding,
}: {
  id: string;
  size: number;
  skin: TileSkin;
  selecting: boolean;
  selected: boolean;
  holding: boolean;
}) {
  // Liquid Glass keeps a chosen picture its size and washes it out.
  const chosen = selected && !skin.glass;
  const target = chosen ? CHOSEN : holding ? HELD : 0;
  const edge = useSharedValue(chosen ? CHOSEN : 0);
  const shownFor = useRef(id);
  useEffect(() => {
    const recycled = shownFor.current !== id;
    shownFor.current = id;
    edge.value = recycled ? target : withTiming(target, holding ? SINK : STEP_BACK);
  }, [id, target, holding, edge]);
  const frame = useAnimatedStyle(() => ({ transform: [{ scale: (1 - 2 * edge.value) / (1 - 2 * CHOSEN) }] }));

  return (
    <Animated.View exiting={FadeOut.duration(120)} style={StyleSheet.absoluteFill} pointerEvents="none">
      <Animated.View style={[StyleSheet.absoluteFill, { borderWidth: size * CHOSEN, borderColor: skin.sunken }, frame]} />
      {selected ? <Animated.View entering={FadeIn.duration(120)} exiting={FadeOut.duration(120)} style={[StyleSheet.absoluteFill, styles.washed]} /> : null}
      {selecting ? (
        <Animated.View entering={FadeIn.duration(120)} style={[styles.check, { backgroundColor: selected ? skin.accent : "rgba(14,14,14,0.25)" }]}>
          <Pop key={id} on={selected}>
            <CheckIcon color={selected ? skin.onAccent : "transparent"} size={16} />
          </Pop>
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: GAP, marginBottom: GAP },
  picture: { ...StyleSheet.absoluteFill, overflow: "hidden" },
  away: { opacity: 0 },
  badge: { position: "absolute", flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 5, height: 18, backgroundColor: "rgba(14,14,14,0.75)" },
  badgeText: { color: ON_STAGE, fontSize: 11, fontVariant: ["tabular-nums"] },
  topRight: { top: 4, right: 4 },
  bottomRight: { bottom: 4, right: 4 },
  bottomLeft: { bottom: 4, left: 4 },
  washed: { backgroundColor: "rgba(252,252,252,0.25)" },
  check: { position: "absolute", right: 6, bottom: 6, width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", borderWidth: 1.5, borderColor: ON_STAGE },
});

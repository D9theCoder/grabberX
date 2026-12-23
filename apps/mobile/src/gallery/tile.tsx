import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { Animated as Eased, Easing as EasedCurve, Pressable, StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeOut, withSpring } from "react-native-reanimated";
import type { GridTile } from "@grabberx/shared/gallery/sections";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { formatDuration } from "@grabberx/shared/lib/post-info";
import { singleTitle } from "@grabberx/shared/lib/singles";
import { GAP } from "../core/grid-geometry";
import { onPhoneAs, subscribeKept } from "../state/keep";
import type { OnPhone } from "../state/keep";
import { useLibrary } from "../state/library-context";
import { hasCachedCopyFor, subscribeCachedCopies } from "../state/smooth-copies";
import { useAway } from "../ui/flight";
import { CheckIcon, ClockIcon, PhoneIcon, SmoothIcon, StackIcon, StarIcon } from "../ui/icons";
import { useLook } from "../ui/look";
import { Pop, SPRING } from "../ui/motion";
import { Text } from "../ui/text";
import { ON_STAGE, useColors, useShape } from "../ui/theme";
import { Thumb } from "./thumb";

export { MONTH_HEIGHT } from "../core/grid-geometry";

type EasedValue = InstanceType<typeof Eased.Value>;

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
  ink: string;
  paper: string;
  badgeRadius: number;
  /** Marks a tile whose file is on this phone (Settings → Phone). */
  phoneBadge: boolean;
}

export function useTileSkin(): TileSkin {
  const { sunken, accent, onAccent, ink, paper } = useColors();
  const { glass } = useLook();
  const badgeRadius = useShape().badge;
  const phoneBadge = useLibrary().prefs.phoneBadge;
  return useMemo(
    () => ({ glass, sunken, accent, onAccent, ink, paper, badgeRadius, phoneBadge }),
    [glass, sunken, accent, onAccent, ink, paper, badgeRadius, phoneBadge],
  );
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
  website,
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
  /** In Singles: where the file came from. The tile then shows its title too. */
  website?: string;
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
  const smoothed = useSmoothed(file);
  const onPhone = useOnPhone(file, skin.phoneBadge && !selecting);
  const titled = website !== undefined && !selecting;
  const onPhoneIcon = onPhone === "kept" ? <PhoneIcon color={ON_STAGE} size={12} /> : onPhone ? <ClockIcon color={ON_STAGE} size={12} /> : null;
  const badge = [styles.badge, { borderRadius: skin.badgeRadius }];
  const badgeInline = [styles.badgeInline, { borderRadius: skin.badgeRadius }];
  // The PC's thumbnail: held, the whole tile sinks to 0.96 over the hold; chosen (Classic), the picture steps back to
  // 0.9 inside its frame. Liquid Glass keeps a chosen picture its size and washes it out instead.
  const { still } = useLook();
  const sink = useEased(file.id, holding && !still ? HELD : 1, holding ? SINK : RISE);
  const step = useEased(file.id, selected && !skin.glass ? CHOSEN : 1, STEP_BACK);

  return (
    <Pressable
      accessibilityRole={selecting ? "checkbox" : "imagebutton"}
      accessibilityState={selecting ? { checked: selected } : undefined}
      accessibilityLabel={`${video ? "Video" : "Photo"} ${file.filename}${parts > 1 ? `, ${parts} files` : ""}${website ? `, from ${website}` : ""}${favorite ? ", favorite" : ""}${smoothed ? ", smoothed" : ""}${onPhone === "kept" ? ", kept on this phone" : onPhone === "cached" ? ", cached on this phone" : ""}`}
      onPress={press}
      onPressIn={pressIn}
      style={{ width: size, height: size }}
    >
      <Eased.View style={[styles.picture, { backgroundColor: skin.sunken }, away && styles.away, sink !== 1 && { transform: [{ scale: sink }] }]}>
        <Eased.View style={[StyleSheet.absoluteFill, step !== 1 && { transform: [{ scale: step }] }]}>
          <Thumb file={file} />
        </Eased.View>
        {selecting || holding ? <Choosing id={file.id} skin={skin} selecting={selecting} selected={selected} /> : null}
        {titled ? (
          // Over the tile's edge, with the top corners' badges in it, as they would lie on the title.
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.caption}>
            {onPhoneIcon}
            <View style={styles.captionWords}>
              <Text numberOfLines={1} style={styles.badgeText}>
                {singleTitle(file.filename)}
              </Text>
              {website && size >= ROOM_FOR_WEBSITE ? (
                <Text numberOfLines={1} style={[styles.badgeText, styles.quiet]}>
                  {website}
                </Text>
              ) : null}
            </View>
            {parts > 1 ? <StackIcon color={ON_STAGE} size={12} /> : null}
          </View>
        ) : onPhoneIcon ? (
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[badge, styles.topLeft]}>
            {onPhoneIcon}
          </View>
        ) : null}
        {parts > 1 && !titled ? (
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
        {favorite || smoothed ? (
          <View style={[styles.bottomLeft, styles.badgeRow]}>
            {favorite ? (
              starred ? (
                <Animated.View entering={popIn} style={badgeInline}>
                  <StarIcon color={ON_STAGE} size={12} filled />
                </Animated.View>
              ) : (
                <View style={badgeInline}>
                  <StarIcon color={ON_STAGE} size={12} filled />
                </View>
              )
            ) : null}
            {smoothed ? (
              <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={badgeInline}>
                <SmoothIcon color={ON_STAGE} size={12} />
              </View>
            ) : null}
          </View>
        ) : null}
      </Eased.View>
    </Pressable>
  );
});

/** Five across leaves a tile room for one line. */
const ROOM_FOR_WEBSITE = 100;

// Held it sinks slowly, for as long as a hold takes, and comes back quickly; chosen it steps back on an ease-out.
const HELD = 0.96;
const CHOSEN = 0.9;
const SINK = { duration: 400, easing: EasedCurve.linear };
const RISE = { duration: 120, easing: EasedCurve.bezier(0.4, 0, 0.2, 1) };
const STEP_BACK = { duration: 200, easing: EasedCurve.bezier(0, 0, 0.2, 1) };

/**
 * A scale that eases to `target` on the native driver. While it is 1 and still, the tile has a plain style and holds
 * nothing that moves; a value is made the moment it has somewhere to go and let go once it is back. A recycled tile
 * (another `id`) takes its value at once.
 */
function useEased(id: string, target: number, timing: { duration: number; easing: (t: number) => number }): EasedValue | 1 {
  const value = useRef<EasedValue | null>(null);
  const shownFor = useRef(id);
  const [moving, setMoving] = useState(false);
  if (target !== 1 && !value.current) value.current = new Eased.Value(1);
  useLayoutEffect(() => {
    const current = value.current;
    if (!current) return;
    const recycled = shownFor.current !== id;
    shownFor.current = id;
    if (recycled) {
      current.setValue(target);
      if (target === 1) setMoving(false);
      return;
    }
    if (target !== 1) setMoving(true);
    const animation = Eased.timing(current, { toValue: target, ...timing, useNativeDriver: true });
    animation.start(({ finished }) => {
      if (finished && target === 1) setMoving(false);
    });
    return () => animation.stop();
  }, [id, target]);
  return value.current && (target !== 1 || moving) ? value.current : 1;
}

const NO_SYNC = () => () => {};

/**
 * How this phone has the file: kept for good (an original it downloaded itself, or one it keeps by choice), or only cached
 * because it was opened. Only a change of that answer draws the tile again.
 */
function useOnPhone(file: OfflineIndexFile, wanted: boolean): OnPhone | null {
  return useSyncExternalStore(wanted ? subscribeKept : NO_SYNC, () => (wanted ? onPhoneAs(file) : null));
}

/** Whether a smoothed copy of this video is cached locally on this phone. Photos never subscribe. */
function useSmoothed(file: OfflineIndexFile): boolean {
  const video = file.kind === "video";
  return useSyncExternalStore(video ? subscribeCachedCopies : NO_SYNC, () => video && hasCachedCopyFor(file));
}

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

/**
 * What a tile shows only while items are being chosen: the mark on a chosen picture (the PC's ink ring with a paper
 * line inside it in Classic, a wash in Liquid Glass) and the check. It lies over the picture instead of wrapping it,
 * so the picture isn't loaded again when this comes and goes.
 */
function Choosing({ id, skin, selecting, selected }: { id: string; skin: TileSkin; selecting: boolean; selected: boolean }) {
  return (
    <Animated.View exiting={FadeOut.duration(120)} style={StyleSheet.absoluteFill} pointerEvents="none">
      {selected ? (
        <Animated.View
          entering={FadeIn.duration(120)}
          exiting={FadeOut.duration(120)}
          style={[StyleSheet.absoluteFill, skin.glass ? styles.washed : [styles.ring, { borderColor: skin.ink }]]}
        >
          {skin.glass ? null : <View style={[styles.paperLine, { borderColor: skin.paper }]} />}
        </Animated.View>
      ) : null}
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
  badgeInline: { flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 5, height: 18, backgroundColor: "rgba(14,14,14,0.75)" },
  badgeRow: { position: "absolute", flexDirection: "row", alignItems: "center", gap: 4 },
  badgeText: { color: ON_STAGE, fontSize: 11, fontVariant: ["tabular-nums"] },
  caption: { position: "absolute", top: 0, left: 0, right: 0, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 6, paddingVertical: 3, backgroundColor: "rgba(14,14,14,0.75)" },
  captionWords: { flex: 1 },
  quiet: { opacity: 0.7 },
  topRight: { top: 4, right: 4 },
  topLeft: { top: 4, left: 4 },
  bottomRight: { bottom: 4, right: 4 },
  bottomLeft: { bottom: 4, left: 4 },
  washed: { backgroundColor: "rgba(252,252,252,0.25)" },
  ring: { borderWidth: 2 },
  paperLine: { ...StyleSheet.absoluteFill, borderWidth: 2 },
  check: { position: "absolute", right: 6, bottom: 6, width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", borderWidth: 1.5, borderColor: ON_STAGE },
});

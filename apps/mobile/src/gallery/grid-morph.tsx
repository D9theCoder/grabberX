/**
 * The grid between two column counts, drawn over the list while a pinch or a choice from the menu moves it. Only the
 * pictures that are on screen are here, each laid out once at the size it started with, which is the size the phone
 * already has it decoded at, and moved by transforms from one value. Nothing renders again while the fingers move.
 */
import { createContext, use, useEffect, useLayoutEffect } from "react";
import type { ReactNode, Ref } from "react";
import { StyleSheet, View } from "react-native";
import type { StyleProp, ViewInstance, ViewProps, ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useDerivedValue, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { between } from "../core/grid-geometry";
import { fileOfTile } from "../core/library";
import type { MorphMonth, MorphTile } from "../core/grid-geometry";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { DURATION } from "@grabberx/shared/lib/motion-core";
import { useLook } from "../ui/look";
import { BASE, SPRING } from "../ui/motion";
import { useColors } from "../ui/theme";
import { Thumb } from "./thumb";
import type { Morph, Reflow } from "./use-grid";

/** How long the morph takes to leave the stretched list's shape for the fingers' own. */
const CATCH_UP = { duration: DURATION.press };

export function GridMorph({
  morph,
  header,
  renderMonth,
}: {
  morph: Morph & {
    level: SharedValue<number>;
    veil: SharedValue<number>;
    /** How far the list under it was stretched by the pinch, and about which point. */
    stretch: SharedValue<number>;
    originX: SharedValue<number>;
    originY: SharedValue<number>;
    begin: (id: number) => void;
  };
  /** What the list has above its first row. */
  header: ReactNode;
  renderMonth: (row: MorphMonth["row"]) => ReactNode;
}) {
  const { paper, sunken } = useColors();
  const { veil, offsets, sizes, start, view, pinned, direct, stretch, originX, originY } = morph;
  // It appears exactly as the stretched list under it looks, and from there catches up with where the fingers are.
  const caught = useSharedValue(direct ? 1 : 0);
  const fingers = morph.level;
  const level = useDerivedValue(() => start + (fingers.value - start) * caught.value);
  const shown = useAnimatedStyle(() => ({ opacity: veil.value }));
  const stretched = useAnimatedStyle(() => ({
    transformOrigin: [originX.value, originY.value, 0],
    transform: [{ scale: 1 + (stretch.value - 1) * (1 - caught.value) }],
  }));
  const title = useAnimatedStyle(() => ({ transform: [{ translateY: -between(offsets, level.value) }] }));

  // Not before the pictures have had a frame to draw themselves; until then the list underneath is stretched.
  useEffect(() => {
    caught.value = direct ? 1 : 0;
    let after = 0;
    const frame = requestAnimationFrame(() => {
      veil.value = 1;
      caught.value = withTiming(1, CATCH_UP);
      after = requestAnimationFrame(() => morph.begin(morph.id));
    });
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(after);
    };
  }, [morph.id]);

  return (
    // Faded as one layer: alone, Android gives each child the opacity, and the paper bleaches the pictures on it.
    <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: paper }, shown]} pointerEvents="none" needsOffscreenAlphaCompositing>
      <Animated.View style={[StyleSheet.absoluteFill, stretched]}>
        <Animated.View style={[styles.across, title]}>{header}</Animated.View>
        {morph.months.map((month) => (
          <Month key={month.row.key} y={month.y} level={level}>
            {renderMonth(month.row)}
          </Month>
        ))}
        {morph.tiles.map((entry) => {
          const file = fileOfTile(view, entry.tile)!;
          return <Moving key={file.id} entry={entry} file={file} sizes={sizes} base={sizes[start]!} level={level} color={sunken} />;
        })}
        {pinned ? <View style={styles.across}>{renderMonth(pinned)}</View> : null}
      </Animated.View>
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

const RowsHidden = createContext(false);

/** Goes round the list, with `GridCell` for its cells. `moving` is while a `GridReflow` draws its rows for it. */
export function GridRows({ moving, children }: { moving: boolean; children: ReactNode }) {
  const { glass } = useLook();
  return <RowsHidden value={glass && moving}>{children}</RowsHidden>;
}

/** A cell of the list. It reads for itself whether it is hidden, so the rows in it don't draw again for that. */
export function GridCell({ style, ...props }: ViewProps & { ref?: Ref<ViewInstance> }) {
  const hidden = use(RowsHidden);
  // Never flattened: a view that comes and goes with its opacity would take its tiles out and put them back.
  return <View {...props} collapsable={false} style={[style, hidden && styles.hidden]} />;
}

/**
 * The grid after a filter, sort or delete, drawn over the list while its tiles travel from where they were to where
 * they are now on the release spring, transforms only, and new ones fade in (useFlip on the PC). The list underneath
 * is already laid out the new way, so when the last tile lands this goes and nothing changes on screen.
 *
 * The list's own header is left uncovered rather than copied: the filter and sort that started the reflow are in it,
 * and a copy would be a new control, already on the new choice, hiding the real one's lens as it slides across.
 *
 * In Liquid Glass the list's rows are hidden (`GridRows`) and nothing is laid over them: the shadow of the sort button,
 * pressed a moment ago, falls past the end of the header, and paper from there down cut it off in a straight line.
 */
export function GridReflow({
  reflow,
  renderMonth,
  onDone,
}: {
  reflow: Reflow;
  renderMonth: (row: MorphMonth["row"]) => ReactNode;
  onDone: (id: number) => void;
}) {
  const { paper, sunken } = useColors();
  const { glass } = useLook();
  const travel = useSharedValue(0);
  const fade = useSharedValue(0);
  const { id, view, size, offset, header } = reflow;

  useLayoutEffect(() => {
    const land = () => requestAnimationFrame(() => onDone(id));
    travel.value = withSpring(1, SPRING.release, (finished) => {
      "worklet";
      if (finished) scheduleOnRN(land);
    });
    fade.value = withTiming(1, BASE);
  }, [id]);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {glass ? null : <View style={[StyleSheet.absoluteFill, { top: Math.max(0, header - offset), backgroundColor: paper }]} />}
      {reflow.months.map((month) => (
        <Travelling key={month.row.key} from={month.from === null ? null : { x: 0, y: month.from }} to={{ x: 0, y: month.to }} travel={travel} fade={fade} style={styles.across}>
          {renderMonth(month.row)}
        </Travelling>
      ))}
      {view
        ? reflow.tiles.map((entry) => {
            const file = fileOfTile(view, entry.tile);
            if (!file) return null;
            return (
              <Travelling key={entry.key} from={entry.from} to={entry.to} travel={travel} fade={fade} style={[styles.tile, { width: size, height: size, backgroundColor: sunken }]}>
                <Thumb file={file} />
              </Travelling>
            );
          })
        : null}
      {reflow.pinned ? <View style={styles.across}>{renderMonth(reflow.pinned)}</View> : null}
    </View>
  );
}

function Travelling({
  from,
  to,
  travel,
  fade,
  style,
  children,
}: {
  from: { x: number; y: number } | null;
  to: { x: number; y: number };
  travel: SharedValue<number>;
  fade: SharedValue<number>;
  style: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const moving = useAnimatedStyle(() => {
    const away = 1 - travel.value;
    return {
      opacity: from ? 1 : fade.value,
      transform: [{ translateX: to.x + (from ? (from.x - to.x) * away : 0) }, { translateY: to.y + (from ? (from.y - to.y) * away : 0) }],
    };
  });
  return <Animated.View style={[style, moving]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({
  across: { position: "absolute", top: 0, left: 0, right: 0 },
  hidden: { opacity: 0 },
  tile: { position: "absolute", top: 0, left: 0, overflow: "hidden" },
});

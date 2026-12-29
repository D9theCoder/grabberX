/**
 * The Library's covers between two column counts, drawn over the list while a live pinch moves them (`useCardZoom`).
 * Each cover is laid out once at the size it started at and moved by transforms from the pinch's one value, so
 * nothing renders again while the fingers move. The names fade as the covers leave their places; the list for the
 * count the pinch settles at brings its own.
 */
import { useLayoutEffect } from "react";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import { coverSpot } from "../core/card-grid";
import type { CardLayout } from "../core/card-grid";
import { between } from "../core/grid-geometry";
import type { AlbumCard } from "../core/library";
import { useColors, useShape } from "../ui/theme";
import { CardLabel, CoverMarks } from "./album-card";
import { Thumb } from "./thumb";
import type { CardMorph as Morph } from "./use-card-zoom";

export function CardMorph({ morph, header, fresh, paused }: { morph: Morph; header: ReactNode; fresh: ReadonlySet<string>; paused: ReadonlySet<string> }) {
  const { offsets, level, layouts, start } = morph;
  const title = useAnimatedStyle(() => ({ transform: [{ translateY: -between(offsets, level.value) }] }));
  // Once its covers are on screen over the list's own, the list can go without a flicker.
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(morph.onShown);
    return () => cancelAnimationFrame(frame);
  }, [morph.id]);
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Animated.View style={[styles.across, title]}>{header}</Animated.View>
      {morph.cards.map(({ card, index }) => (
        <MovingCard key={card.folder} card={card} fresh={fresh.has(card.folder)} paused={paused.has(card.folder)} index={index} layouts={layouts} offsets={offsets} header={morph.header} start={start} level={level} />
      ))}
    </View>
  );
}

function MovingCard({
  card,
  fresh,
  paused,
  index,
  layouts,
  offsets,
  header,
  start,
  level,
}: {
  card: AlbumCard;
  fresh: boolean;
  paused: boolean;
  index: number;
  layouts: CardLayout[];
  offsets: number[];
  header: number;
  start: number;
  level: SharedValue<number>;
}) {
  const colors = useColors();
  const shape = useShape();
  const spots = layouts.map((layout, at) => {
    const spot = coverSpot(layout, index);
    return { x: spot.x, y: header + spot.y - offsets[at]!, size: spot.size };
  });
  const xs = spots.map((spot) => spot.x);
  const ys = spots.map((spot) => spot.y);
  const sizes = spots.map((spot) => spot.size);
  const base = layouts[start]!;
  // From the cover's top left corner (`styles.card`), where the spots are measured from.
  const moved = useAnimatedStyle(() => ({
    transform: [{ translateX: between(xs, level.value) }, { translateY: between(ys, level.value) }, { scale: between(sizes, level.value) / base.cover }],
  }));
  const label = useAnimatedStyle(() => ({ opacity: Math.max(0, 1 - Math.abs(level.value - start) * 4) }));
  return (
    <Animated.View style={[styles.card, { width: base.cover }, moved]}>
      <View style={[styles.cover, { width: base.cover, height: base.cover, backgroundColor: colors.sunken, borderRadius: shape.cover }]}>
        {card.cover ? <Thumb file={card.cover} /> : null}
        {/* As the list's card draws it, and gone with the name while the covers move. */}
        <Animated.View style={[StyleSheet.absoluteFill, label]}>
          <CoverMarks layout={base} fresh={fresh} paused={paused} />
        </Animated.View>
      </View>
      <Animated.View style={label}>
        <CardLabel card={card} layout={base} />
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  across: { position: "absolute", left: 0, right: 0, top: 0 },
  card: { position: "absolute", left: 0, top: 0, transformOrigin: [0, 0, 0] },
  cover: { overflow: "hidden" },
});

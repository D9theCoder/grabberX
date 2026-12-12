/**
 * The Library's cards moving to a new order (useCardFlip in src/components/gallery/album-transition.tsx): each card on
 * screen before or after travels from its old place to its new one on the release spring. The list recycles its cells,
 * so the cards in motion are drawn over it, laid out once where they end and moved by transforms, while the list's own
 * cards wait unseen underneath; when the last one lands the list shows again exactly as they left it.
 */
import { createContext, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { AlbumCard } from "../core/library";
import { useLook } from "../ui/look";
import { SPRING } from "../ui/motion";

/** The cards in motion: the list does not draw its own of these until they land. */
export const CardsMoving = createContext<ReadonlySet<string>>(new Set());

export interface CardGrid {
  /** Above the first row, in the list. */
  header: number;
  /** One card's size, and the room left and right of the grid. */
  width: number;
  height: number;
  inset: number;
  columns: number;
  /** How far the list is scrolled, and how tall it is on screen. */
  offset: number;
  view: number;
}

interface Move {
  card: AlbumCard;
  from: { x: number; y: number };
  to: { x: number; y: number };
}

interface Reflow {
  id: number;
  moves: Move[];
  moving: ReadonlySet<string>;
}

function placeOf(grid: CardGrid, index: number) {
  return {
    x: grid.inset + (index % grid.columns) * grid.width,
    y: grid.header + Math.floor(index / grid.columns) * grid.height - grid.offset,
  };
}

/**
 * Watches the order of `cards` and, when it changes while the Library is on screen, returns what moves. `grid` is read
 * at that moment.
 */
export function useCardFlip(cards: readonly AlbumCard[], grid: () => CardGrid | null, enabled: boolean) {
  const { still } = useLook();
  const before = useRef<readonly AlbumCard[] | null>(null);
  const [reflow, setReflow] = useState<Reflow | null>(null);
  const ids = useRef(0);

  useLayoutEffect(() => {
    const was = before.current;
    before.current = cards;
    const shape = grid();
    if (!was || !enabled || still || !shape || shape.height <= 0) return;
    const order = cards.map((card) => card.folder).join("\n");
    if (was.map((card) => card.folder).join("\n") === order) return;
    const oldIndex = new Map(was.map((card, index) => [card.folder, index]));
    const seen = (y: number) => y + shape.height > 0 && y < shape.view;
    const moves: Move[] = [];
    cards.forEach((card, index) => {
      const old = oldIndex.get(card.folder);
      if (old === undefined) return;
      const from = placeOf(shape, old);
      const to = placeOf(shape, index);
      if ((from.x === to.x && from.y === to.y) || (!seen(from.y) && !seen(to.y))) return;
      moves.push({ card, from, to });
    });
    if (moves.length > 0) setReflow({ id: ++ids.current, moves, moving: new Set(moves.map((move) => move.card.folder)) });
  }, [cards]);

  return { reflow, done: (id: number) => setReflow((current) => (current?.id === id ? null : current)) };
}

export function CardReflow({
  reflow,
  width,
  onDone,
  renderCard,
}: {
  reflow: Reflow | null;
  width: number;
  onDone: (id: number) => void;
  renderCard: (card: AlbumCard) => ReactNode;
}) {
  const landed = useRef({ id: 0, count: 0 });
  if (!reflow) return null;
  const land = () => {
    if (landed.current.id !== reflow.id) landed.current = { id: reflow.id, count: 0 };
    landed.current.count++;
    // A frame for the list's cards to be drawn again under the last one before the copies go.
    if (landed.current.count === reflow.moves.length) requestAnimationFrame(() => onDone(reflow.id));
  };
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {reflow.moves.map((move) => (
        <Moving key={`${reflow.id}:${move.card.folder}`} move={move} width={width} onLanded={land}>
          {renderCard(move.card)}
        </Moving>
      ))}
    </View>
  );
}

function Moving({ move, width, onLanded, children }: { move: Move; width: number; onLanded: () => void; children: ReactNode }) {
  const away = useSharedValue(1);
  useLayoutEffect(() => {
    away.value = withSpring(0, SPRING.release, (finished) => {
      "worklet";
      if (finished !== undefined) scheduleOnRN(onLanded);
    });
  }, []);
  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: (move.from.x - move.to.x) * away.value }, { translateY: (move.from.y - move.to.y) * away.value }],
  }));
  return <Animated.View style={[styles.card, { left: move.to.x, top: move.to.y, width }, style]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({
  card: { position: "absolute" },
});

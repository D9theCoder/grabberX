/**
 * One album of the Library's grid: its cover, its name and how many files. Every part has the height `CardLayout`
 * gives it, so a card drawn at any column count is exactly where `core/card-grid.ts` says.
 */
import { memo, use, useCallback } from "react";
import { StyleSheet, View } from "react-native";
import type { ViewInstance } from "react-native";
import { useSharedValue } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import type { CardLayout } from "../core/card-grid";
import { counted } from "../core/look";
import type { AlbumCard } from "../core/library";
import { useAway } from "../ui/flight";
import { PressScale } from "../ui/motion";
import { type, useColors, useShape } from "../ui/theme";
import { Text } from "../ui/text";
import { Thumb } from "./thumb";
import { CardsMoving } from "./use-card-flip";

/** How far a card shrinks under the finger. */
export const PRESSED = 0.97;

/** The name and the count under a cover, `layout.cover` wide. */
export function CardLabel({ card, layout }: { card: AlbumCard; layout: CardLayout }) {
  const colors = useColors();
  return (
    <View style={{ marginTop: layout.nameGap }}>
      <View style={[styles.line, { height: layout.nameHeight }]}>
        <Text numberOfLines={1} style={[layout.smallName ? type.small : type.label, layout.smallName && styles.smallName, { color: colors.ink }]}>
          {card.folder}
        </Text>
      </View>
      {layout.countHeight > 0 ? (
        <View style={[styles.line, { height: layout.countHeight }]}>
          <Text numberOfLines={1} style={[type.small, styles.numbers, layout.smallName && styles.smallCount, { color: colors.ink2 }]}>
            {counted(card.files, "file")}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

export const AlbumCardView = memo(function AlbumCardView({
  card,
  layout,
  covers,
  onPress,
  onPressIn,
}: {
  card: AlbumCard;
  layout: CardLayout;
  /** Where each mounted card is, unscaled by the press, for the flight to the album. */
  covers: Map<string, ViewInstance>;
  onPress: (card: AlbumCard, pressed: SharedValue<number>) => void;
  onPressIn?: (card: AlbumCard) => void;
}) {
  const colors = useColors();
  const shape = useShape();
  const away = useAway(card.cover?.id ?? "");
  const moving = use(CardsMoving).has(card.folder);
  const pressed = useSharedValue(0);
  const cover = useCallback(
    (view: ViewInstance | null) => {
      if (!view) return;
      covers.set(card.folder, view);
      return () => {
        // The list reuses cards, so another one may have taken this folder over by now.
        if (covers.get(card.folder) === view) covers.delete(card.folder);
      };
    },
    [covers, card.folder],
  );
  return (
    <View ref={cover} collapsable={false} style={[{ height: layout.height }, moving && styles.away]}>
      <PressScale
        to={PRESSED}
        progress={pressed}
        accessibilityRole="button"
        accessibilityLabel={`${card.folder}, ${counted(card.files, "file")}`}
        onPress={() => onPress(card, pressed)}
        onPressIn={onPressIn && (() => onPressIn(card))}
        style={{ paddingHorizontal: layout.cardInset, paddingBottom: layout.bottom }}
      >
        <View style={[styles.cover, { backgroundColor: colors.sunken, borderRadius: shape.cover }, away && styles.away]}>
          {card.cover ? <Thumb file={card.cover} /> : null}
        </View>
        <CardLabel card={card} layout={layout} />
      </PressScale>
    </View>
  );
});

const styles = StyleSheet.create({
  line: { justifyContent: "center", overflow: "hidden" },
  numbers: { fontVariant: ["tabular-nums"] },
  smallName: { fontWeight: "500" },
  smallCount: { fontSize: 12 },
  away: { opacity: 0 },
  cover: { width: "100%", aspectRatio: 1, overflow: "hidden" },
});

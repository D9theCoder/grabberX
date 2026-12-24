/**
 * One album of the Library's grid: its cover, its name and how many files. Every part has the height `CardLayout`
 * gives it, so a card drawn at any column count is exactly where `core/card-grid.ts` says.
 */
import { albumName, spokenAlbum } from "@grabberx/shared/lib/album-name";
import { memo, use, useCallback } from "react";
import { StyleSheet, View } from "react-native";
import type { StyleProp, ViewInstance, ViewStyle } from "react-native";
import { useSharedValue } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import type { CardLayout } from "../core/card-grid";
import { counted } from "../core/look";
import type { AlbumCard } from "../core/library";
import { SiteTag } from "../ui/site-tag";
import { useAway } from "../ui/flight";
import { PressScale } from "../ui/motion";
import { type, useColors, useShape } from "../ui/theme";
import { Text } from "../ui/text";
import { PausedBadge } from "./paused-badge";
import { Thumb } from "./thumb";
import { CardsMoving } from "./use-card-flip";
import { HOLD_MS } from "@grabberx/shared/gallery/hold-select";

/** How far a card shrinks under the finger. */
export const PRESSED = 0.97;

/** The name and the count under a cover, `layout.cover` wide. */
export function CardLabel({ card, layout }: { card: AlbumCard; layout: CardLayout }) {
  const colors = useColors();
  // The smallest cards have no room for the tag, so two albums of one name keep the names of their folders there.
  const tagged = layout.countHeight > 0;
  return (
    <View style={{ marginTop: layout.nameGap }}>
      <View style={[styles.line, { height: layout.nameHeight }]}>
        <Text numberOfLines={1} style={[layout.smallName ? type.small : type.label, layout.smallName && styles.smallName, { color: colors.ink }]}>
          {tagged ? albumName(card) : card.folder}
        </Text>
      </View>
      {layout.countHeight > 0 ? (
        <View style={[styles.counts, { height: layout.countHeight }]}>
          <SiteTag album={card} />
          <Text numberOfLines={1} style={[type.small, styles.numbers, styles.count, layout.smallName && styles.smallCount, { color: colors.ink2 }]}>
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
  fresh = false,
  paused = false,
  onPress,
  onPressIn,
  onHold,
}: {
  card: AlbumCard;
  layout: CardLayout;
  /** Files came in since the album was last opened. */
  fresh?: boolean;
  /** Automatic updates skip the account. */
  paused?: boolean;
  /** Where each mounted card is, unscaled by the press, for the flight to the album. */
  covers: Map<string, ViewInstance>;
  onPress: (card: AlbumCard, pressed: SharedValue<number>) => void;
  onPressIn?: (card: AlbumCard) => void;
  /** A finger held on the cover: the account's menu, the same as the list row's. */
  onHold?: (card: AlbumCard) => void;
}) {
  const colors = useColors();
  const shape = useShape();
  const away = useAway(card.cover?.id ?? "");
  const moving = use(CardsMoving).has(card.folder);
  const pressed = useSharedValue(0);
  const corner = newCorner(layout, shape);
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
        accessibilityLabel={`${spokenAlbum(card)}, ${counted(card.files, "file")}${fresh ? ", new files" : ""}${paused ? ", paused" : ""}`}
        onPress={() => onPress(card, pressed)}
        onPressIn={onPressIn && (() => onPressIn(card))}
        onLongPress={onHold && (() => onHold(card))}
        delayLongPress={HOLD_MS}
        accessibilityHint={onHold ? "Touch and hold for more actions" : undefined}
        style={{ paddingHorizontal: layout.cardInset, paddingBottom: layout.bottom }}
      >
        <View style={[styles.cover, { backgroundColor: colors.sunken, borderRadius: shape.cover }, away && styles.away]}>
          {card.cover ? <Thumb file={card.cover} /> : null}
          {fresh ? <NewBadge dot={corner.dot} style={corner.style} /> : null}
          {/* Opposite "New", in the same inset. */}
          {paused ? <PausedBadge onCover dot={corner.dot} style={{ position: "absolute", top: corner.style.top, right: corner.style.left }} /> : null}
        </View>
        <CardLabel card={card} layout={layout} />
      </PressScale>
    </View>
  );
});

/**
 * Says an album has files that came in since it was last opened, in the look's accent and badge shape. `dot` is for
 * covers too small for the word.
 */
export function NewBadge({ dot = false, style }: { dot?: boolean; style?: StyleProp<ViewStyle> }) {
  const { accent, onAccent } = useColors();
  const { badge } = useShape();
  if (dot) return <View style={[styles.dot, { backgroundColor: accent }, style]} />;
  return (
    <View style={[styles.badge, { backgroundColor: accent, borderRadius: badge }, style]}>
      <Text style={[styles.badgeText, { color: onAccent }]}>New</Text>
    </View>
  );
}

/** Where "New" sits on a cover: in its corner, concentric with it; on the smallest covers, a dot. */
export function newCorner(layout: CardLayout, shape: { cover: number; badge: number }): { dot: boolean; style: ViewStyle } {
  const dot = layout.columns >= 6;
  const inset = dot ? 6 : Math.max(6, shape.cover - shape.badge);
  return { dot, style: { position: "absolute", top: inset, left: inset } };
}

const styles = StyleSheet.create({
  badge: { height: 18, paddingHorizontal: 6, justifyContent: "center" },
  badgeText: { fontSize: 11, lineHeight: 14, fontWeight: "600" },
  dot: { width: 8, height: 8, borderRadius: 4 },
  line: { justifyContent: "center", overflow: "hidden" },
  // The tag is in this line and not beside the name, which needs all of the width.
  counts: { flexDirection: "row", alignItems: "center", gap: 5, overflow: "hidden" },
  count: { flexShrink: 1 },
  numbers: { fontVariant: ["tabular-nums"] },
  smallName: { fontWeight: "500" },
  smallCount: { fontSize: 12 },
  away: { opacity: 0 },
  cover: { width: "100%", aspectRatio: 1, overflow: "hidden" },
});

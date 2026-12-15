import { FlashList } from "@shopify/flash-list";
import { router, useIsFocused } from "expo-router";
import { memo, use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, useWindowDimensions, View } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent, ViewInstance } from "react-native";
import { useSharedValue } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import type { Rect } from "@grabberx/shared/lib/motion-core";
import { tileSize } from "../../../core/grid-geometry";
import { counted } from "../../../core/look";
import { accountView, albumCards, COLUMN_CHOICES, sortCards } from "../../../core/library";
import type { AlbumCard } from "../../../core/library";
import { act } from "../../../core/api";
import { updatedAllMessage } from "../../../core/runs";
import { AccountList } from "../../../gallery/account-list";
import { liftOff } from "../../../gallery/use-album-flight";
import { CardReflow, CardsMoving, useCardFlip } from "../../../gallery/use-card-flip";
import { LibraryMenu } from "../../../gallery/menus";
import { OfflineSheet } from "../../../gallery/offline-sheet";
import { Thumb, thumbOf } from "../../../gallery/thumb";
import { useLibrary } from "../../../state/library-context";
import { useAct } from "../../../state/use-pc";
import { TextButton } from "../../../ui/controls";
import { Segmented } from "../../../ui/group";
import { interruptLandings, useAway, windowRect } from "../../../ui/flight";
import { Header, LargeTitle } from "../../../ui/header";
import { GridIcon, ListIcon, MoreIcon, OfflineIcon, SettingsIcon } from "../../../ui/icons";
import { PressScale } from "../../../ui/motion";
import { NOTICE_SPACE, ProblemNotice } from "../../../ui/bars";
import { Screen, usePullRefresh, useTopSpace } from "../../../ui/screen";
import { useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { space, type, useColors, useShape } from "../../../ui/theme";
import { Text } from "../../../ui/text";

const cardKey = (card: AlbumCard) => card.folder;
/** How far a card shrinks under the finger, and the room on each side of its cover. */
const PRESSED = 0.97;
const CARD_INSET = 7;
const LIST_INSET = 9;
const NONE_MOVING: ReadonlySet<string> = new Set();
// An album that moves to the front must not take the scroll position with it.
const STAY_PUT = { disabled: true };
/** The PC's "View as" switch. */
const VIEWS = [
  { value: "grid" as const, label: "Grid", icon: (color: string) => <GridIcon color={color} size={20} /> },
  { value: "list" as const, label: "List", icon: (color: string) => <ListIcon color={color} size={20} /> },
];

export default function LibraryScreen() {
  const { listing, prefs, problem, refreshing, refresh, session, sync, setView } = useLibrary();
  const list = prefs.view === "list";
  const covers = useRef(new Map<string, ViewInstance>());
  const colors = useColors();
  const shape = useShape();
  const { width } = useWindowDimensions();
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const onScroll = useTabScroll();
  const pc = useAct();
  const [menu, setMenu] = useState(false);
  const [offline, setOffline] = useState(false);
  const pullToRefresh = usePullRefresh(refresh);

  const cards = useMemo(() => (listing ? albumCards(listing) : []), [listing]);
  // Covers don't order by file count.
  const sort = !list && prefs.sort === "files" ? "opened" : prefs.sort;
  const ranked = useMemo(() => sortCards(cards, sort, prefs.openedAt), [cards, sort, prefs.openedAt]);
  // Opening an album moves its card to the front; that waits until the album has faded in over the cards.
  const focused = useIsFocused();
  const [sorted, setSorted] = useState(ranked);
  useEffect(() => {
    if (focused) {
      setSorted(ranked);
      return;
    }
    const timer = setTimeout(() => setSorted(ranked), 600);
    return () => clearTimeout(timer);
  }, [ranked, focused]);
  const files = listing?.files.length ?? 0;
  const summary = listing ? `${counted(cards.length, "account")}, ${counted(files, "file")}` : null;
  const openSettings = () => router.push("/settings");
  const updateAll = () =>
    void pc.perform(
      "update",
      (session) => act(session, { action: "accounts.update" }),
      (done) => updatedAllMessage(done.started, done.skipped),
    );

  const grouped = prefs.groupPosts;
  const media = useRef({ session, sync, offline: problem?.kind === "unreachable", width, radius: shape.cover, listing, grouped });
  media.current = { session, sync, offline: problem?.kind === "unreachable", width, radius: shape.cover, listing, grouped };
  // Sorting a big album into months takes a moment, so it starts while the finger is still down. The album gets the
  // same answer back.
  const ready = useCallback((card: AlbumCard) => {
    const { listing, grouped } = media.current;
    if (listing) accountView(listing, card.folder, { grouped });
  }, []);
  /** Opens the album, its cover flying in from `rect`, where it is drawn now, when there is one. Both views open so. */
  const fly = useCallback((card: AlbumCard, rect: Rect | null, radius: number) => {
    const { session, sync, offline, width } = media.current;
    if (rect && card.cover && session) {
      liftOff({
        folder: card.folder,
        fileId: card.cover.id,
        rect,
        source: thumbOf(card.cover, session, sync, offline),
        radius,
        size: tileSize(width, Math.min(...COLUMN_CHOICES)),
      });
    }
    router.push({ pathname: "/account/[name]", params: { name: card.folder } });
  }, []);
  const open = useCallback(
    async (card: AlbumCard, pressed: SharedValue<number>) => {
      const { session, radius } = media.current;
      const box = card.cover && session ? await windowRect(covers.current.get(card.folder) ?? null) : null;
      if (!box) return fly(card, null, 0);
      // The card is still shrunk a little under the finger (PressScale, about its middle): the copy starts where the
      // cover is drawn now, so it lifts off without a jump.
      const scale = 1 - (1 - PRESSED) * pressed.value;
      const middleX = box.left + box.width / 2;
      const middleY = box.top + box.height / 2;
      const side = box.width - 2 * CARD_INSET;
      const rect = {
        left: middleX + (box.left + CARD_INSET - middleX) * scale,
        top: middleY + (box.top - middleY) * scale,
        width: side * scale,
        height: side * scale,
      };
      fly(card, rect, radius * scale);
    },
    [fly],
  );
  // A new order moves the cards on screen to their new places, as the PC's useCardFlip does.
  const geometry = useRef({ header: 0, height: 0, offset: 0, view: 0 });
  const noteHeight = useCallback((height: number) => {
    geometry.current.height = height;
  }, []);
  const renderCard = useCallback(
    ({ item }: { item: AlbumCard }) => <Card card={item} covers={covers.current} onPress={open} onPressIn={ready} onHeight={noteHeight} />,
    [open, ready, noteHeight],
  );
  const cardWidth = (width - 2 * LIST_INSET) / 2;
  const flip = useCardFlip(
    sorted,
    () => ({ ...geometry.current, width: cardWidth, inset: LIST_INSET, columns: 2 }),
    focused && !list,
  );
  const moving = flip.reflow?.moving ?? NONE_MOVING;
  const scrolled = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      geometry.current.offset = event.nativeEvent.contentOffset.y;
      onScroll(event);
    },
    [onScroll],
  );
  const copies = useRef(new Map<string, ViewInstance>());
  const drawMoving = useCallback((card: AlbumCard) => <Card card={card} covers={copies.current} onPress={() => {}} />, []);

  const title = (
    <View style={[styles.titleBlock, list && styles.listTitle, { paddingTop: top }]} onLayout={(event) => (geometry.current.header = event.nativeEvent.layout.height)}>
      <LargeTitle title="Library" subtitle={summary} inset={false} />
    </View>
  );
  const nothing =
    !listing && refreshing ? (
      <View style={styles.empty}>
        <ActivityIndicator color={colors.accent} />
        <Text style={[type.body, { color: colors.ink2 }]}>Reading your library</Text>
      </View>
    ) : listing && !problem ? (
      <Text style={[type.body, styles.emptyText, { color: colors.ink2 }]}>Nothing downloaded yet.</Text>
    ) : null;

  return (
    <Screen
      header={
        <Header start={<Segmented label="View as" value={prefs.view} options={VIEWS} onChange={setView} />}>
          <TextButton accessibilityLabel="Settings" icon={<SettingsIcon color={colors.accent} />} onPress={openSettings} />
          <TextButton accessibilityLabel="Offline on this phone" icon={<OfflineIcon color={colors.accent} />} onPress={() => setOffline(true)} />
          <TextButton menu accessibilityLabel="Library options" icon={<MoreIcon color={colors.accent} />} onPress={() => setMenu(true)} />
        </Header>
      }
      floating={<ProblemNotice message={pc.message} />}
    >
      <View style={styles.fill} onLayout={(event) => (geometry.current.view = event.nativeEvent.layout.height)}>
        {list ? (
          <AccountList
            cards={ranked}
            title={title}
            empty={nothing}
            pc={pc}
            onOpen={fly}
            onPressIn={ready}
            onScroll={onScroll}
            refreshControl={pullToRefresh}
          />
        ) : (
          <>
            <CardsMoving value={moving}>
              <FlashList
                data={sorted}
                numColumns={2}
                keyExtractor={cardKey}
                renderItem={renderCard}
                extraData={moving}
                maintainVisibleContentPosition={STAY_PUT}
                onTouchStart={interruptLandings}
                onScrollBeginDrag={interruptLandings}
                onScroll={scrolled}
                scrollEventThrottle={16}
                contentContainerStyle={{ paddingHorizontal: LIST_INSET, paddingBottom: tabSpace + NOTICE_SPACE }}
                refreshControl={pullToRefresh}
                ListHeaderComponent={title}
                ListEmptyComponent={nothing}
              />
            </CardsMoving>
            <CardReflow reflow={flip.reflow} width={cardWidth} onDone={flip.done} renderCard={drawMoving} />
          </>
        )}
      </View>
      <LibraryMenu open={menu} onClose={() => setMenu(false)} busy={pc.busy !== null} onUpdateAll={updateAll} onSettings={openSettings} />
      <OfflineSheet open={offline} onClose={() => setOffline(false)} />
    </Screen>
  );
}
const Card = memo(function Card({
  card,
  covers,
  onPress,
  onPressIn,
  onHeight,
}: {
  card: AlbumCard;
  /** Where each mounted card is, unscaled by the press, for the flight to the album. */
  covers: Map<string, ViewInstance>;
  onPress: (card: AlbumCard, pressed: SharedValue<number>) => void;
  onPressIn?: (card: AlbumCard) => void;
  onHeight?: (height: number) => void;
}) {
  const colors = useColors();
  const shape = useShape();
  const away = useAway(card.cover?.id ?? "");
  const moving = use(CardsMoving).has(card.folder);
  const pressed = useSharedValue(0);
  const count = counted(card.files, "file");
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
    <View ref={cover} collapsable={false} style={moving && styles.away} onLayout={onHeight && ((event) => onHeight(event.nativeEvent.layout.height))}>
      <PressScale
        to={PRESSED}
        progress={pressed}
        accessibilityRole="button"
        accessibilityLabel={`${card.folder}, ${count}`}
        onPress={() => onPress(card, pressed)}
        onPressIn={onPressIn && (() => onPressIn(card))}
        style={styles.card}
      >
        <View style={[styles.cover, { backgroundColor: colors.sunken, borderRadius: shape.cover }, away && styles.away]}>
          {card.cover ? <Thumb file={card.cover} /> : null}
        </View>
        <Text numberOfLines={1} style={[type.label, styles.name, { color: colors.ink }]}>
          {card.folder}
        </Text>
        <Text numberOfLines={1} style={[type.small, styles.numbers, { color: colors.ink2 }]}>
          {count}
        </Text>
      </PressScale>
    </View>
  );
});

const styles = StyleSheet.create({
  fill: { flex: 1 },
  titleBlock: { paddingHorizontal: 7 },
  listTitle: { paddingHorizontal: space.small },
  numbers: { fontVariant: ["tabular-nums"] },
  empty: { alignItems: "center", gap: 12, paddingTop: 48 },
  emptyText: { paddingHorizontal: 7 },
  card: { paddingHorizontal: CARD_INSET, paddingBottom: 20 },
  away: { opacity: 0 },
  cover: { width: "100%", aspectRatio: 1, overflow: "hidden" },
  name: { marginTop: 8 },
});

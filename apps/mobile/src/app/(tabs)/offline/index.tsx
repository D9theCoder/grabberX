import { albumName, isAlbumNamed, spokenAlbum } from "@grabberx/shared/lib/album-name";
import { SiteTag } from "../../../ui/site-tag";
import { FlashList } from "@shopify/flash-list";
import { router } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent, ViewInstance } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import { formatBytes } from "@grabberx/shared/lib/format";
import type { Rect } from "@grabberx/shared/lib/motion-core";
import { tileSize } from "../../../core/grid-geometry";
import { accountView, albumCards, albumStories, COLUMN_CHOICES, LIST_SORTS, sortCards } from "../../../core/library";
import type { AlbumCard, LibrarySort } from "../../../core/library";
import { counted } from "../../../core/look";
import { AlbumCardView, PRESSED } from "../../../gallery/album-card";
import { CardMorph } from "../../../gallery/card-morph";
import { FindField } from "../../../gallery/find-field";
import { LIBRARY_ICONS } from "../../../gallery/menus";
import { OfflineTag } from "../../../gallery/offline-tag";
import { Thumb, thumbOf } from "../../../gallery/thumb";
import { liftOff, useAlbumHome } from "../../../gallery/use-album-flight";
import { useCardZoom } from "../../../gallery/use-card-zoom";
import { useLibrary } from "../../../state/library-context";
import { useSaved } from "../../../state/use-saved";
import { NOTICE_SPACE } from "../../../ui/bars";
import { SecondaryButton, TextButton } from "../../../ui/controls";
import { interruptLandings, windowRect } from "../../../ui/flight";
import { mayOpen, openScreen } from "../../../ui/go";
import { Segmented } from "../../../ui/group";
import { Header, LargeTitle } from "../../../ui/header";
import { ChevronIcon, GridIcon, ListIcon, MoreIcon } from "../../../ui/icons";
import { useLook } from "../../../ui/look";
import { PressGround } from "../../../ui/motion";
import { afterClosing, Menu, SheetHeading, SheetRow } from "../../../ui/overlays";
import { Screen, usePullRefresh, useTopSpace } from "../../../ui/screen";
import { useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { Text } from "../../../ui/text";
import { space, TOUCH, type, useColors, useShape } from "../../../ui/theme";

const cardKey = (card: AlbumCard) => card.folder;
const STAY_PUT = { disabled: true };
const VIEWS = [
  { value: "grid" as const, label: "Grid", icon: (color: string) => <GridIcon color={color} size={20} /> },
  { value: "list" as const, label: "List", icon: (color: string) => <ListIcon color={color} size={20} /> },
];

/** The Library with its Offline tag on: only accounts with media saved on this phone. */
export default function OfflineScreen() {
  const { offline, problem, session, thumbs, prefs, refresh, setView, setHomeColumns } = useLibrary();
  const saved = useSaved(offline);
  const list = prefs.view === "list";
  const covers = useRef(new Map<string, ViewInstance>());
  const rowCovers = useRef(new Map<string, ViewInstance>());
  const colors = useColors();
  const { material } = useLook();
  const shape = useShape();
  const { width, height } = useWindowDimensions();
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const onScroll = useTabScroll();
  const pullToRefresh = usePullRefresh(refresh);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<LibrarySort>("name");
  const [menu, setMenu] = useState(false);

  const cards = useMemo(() => (saved ? albumCards(saved.listing) : []), [saved]);
  const ranked = useMemo(() => {
    const matched = cards.filter((card) => isAlbumNamed(card, query));
    return sortCards(matched, sort, prefs.openedAt, prefs.views);
  }, [cards, query, sort, prefs.openedAt, prefs.views]);

  const away = offline || problem?.kind === "unreachable";
  const flights = prefs.albumTransition === "flight";
  const media = useRef({ saved, grouped: prefs.groupPosts, session, thumbs, away, width, radius: shape.cover, flights });
  media.current = { saved, grouped: prefs.groupPosts, session, thumbs, away, width, radius: shape.cover, flights };
  const ready = useCallback((card: AlbumCard) => {
    const { saved: current, grouped } = media.current;
    if (current) accountView(current.listing, card.folder, { stories: albumStories(current.listing, card.folder).view, grouped });
  }, []);
  const fly = useCallback((card: AlbumCard, rect: Rect | null, radius: number) => {
    // Before the cover lifts off: a second tap's copy would take the first one's place and never land.
    if (!mayOpen()) return;
    const { session, thumbs, away, width, flights } = media.current;
    if (flights && rect && card.cover && session) {
      liftOff({
        folder: card.folder,
        fileId: card.cover.id,
        rect,
        source: thumbOf(card.cover, session, thumbs, away),
        radius,
        size: tileSize(width, Math.min(...COLUMN_CHOICES)),
      });
    }
    router.push({ pathname: "/offline/account/[name]", params: { name: card.folder } });
  }, []);
  const open = useCallback(
    async (card: AlbumCard, pressed: SharedValue<number>) => {
      if (zoomRef.current.justPinched()) return;
      const { session, radius, flights } = media.current;
      if (!flights) return fly(card, null, 0);
      const inset = zoomRef.current.layout.cardInset;
      const box = card.cover && session ? await windowRect(covers.current.get(card.folder) ?? null) : null;
      if (!box) return fly(card, null, 0);
      const scale = 1 - (1 - PRESSED) * pressed.value;
      const middleX = box.left + box.width / 2;
      const middleY = box.top + box.height / 2;
      const side = box.width - 2 * inset;
      const rect = {
        left: middleX + (box.left + inset - middleX) * scale,
        top: middleY + (box.top - middleY) * scale,
        width: side * scale,
        height: side * scale,
      };
      fly(card, rect, radius * scale);
    },
    [fly],
  );
  const openRow = useCallback(
    async (card: AlbumCard) => {
      const { session, flights } = media.current;
      if (!flights || !card.cover || !session) return fly(card, null, 0);
      const box = await windowRect(rowCovers.current.get(card.folder) ?? null);
      fly(card, box, 8);
    },
    [fly],
  );

  useAlbumHome(
    {
      cover: (folder) => {
        const cover = cards.find((card) => card.folder === folder)?.cover;
        if (!cover || !session) return null;
        const source = thumbOf(cover, session, thumbs, away);
        return { fileId: cover.id, source, radius: list ? 8 : shape.cover, size: list ? 0 : zoomRef.current.layout.cover };
      },
      find: async (folder) => {
        const box = await windowRect((list ? rowCovers.current : covers.current).get(folder) ?? null);
        if (!box) return null;
        const inset = list ? 0 : zoomRef.current.layout.cardInset;
        const side = box.width - 2 * inset;
        const middle = box.top + side / 2;
        return middle > top && middle < height - tabSpace ? { left: box.left + inset, top: box.top, width: side, height: side } : null;
      },
    },
    "offline",
  );

  const geometry = useRef({ header: 0, offset: 0, view: 0 });
  const bottomSpace = tabSpace + NOTICE_SPACE;
  const zoom = useCardZoom({
    cards: ranked,
    columns: prefs.homeColumns,
    width,
    mode: prefs.pinchMode,
    enabled: !list && ranked.length > 0,
    frame: () => ({ header: geometry.current.header, view: geometry.current.view, bottom: bottomSpace }),
    offset: () => geometry.current.offset,
    onColumns: setHomeColumns,
  });
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const { layout } = zoom;

  const renderCard = useCallback(
    ({ item }: { item: AlbumCard }) => <AlbumCardView card={item} layout={layout} covers={covers.current} onPress={open} onPressIn={ready} />,
    [open, ready, layout],
  );
  const renderListRow = useCallback(
    ({ item: card }: { item: AlbumCard }) => (
      <PressGround
        ground={colors.pressed}
        accessibilityRole="button"
        accessibilityLabel={`${spokenAlbum(card)}, ${counted(card.files, "file")}, ${formatBytes(card.bytes)}`}
        onPress={() => void openRow(card)}
        onPressIn={() => ready(card)}
        style={[styles.listRow, { borderBottomColor: colors.line }]}
      >
        <View
          ref={(view) => {
            if (view) rowCovers.current.set(card.folder, view);
            else rowCovers.current.delete(card.folder);
          }}
          collapsable={false}
          style={[styles.listCover, { backgroundColor: colors.sunken }]}
        >
          {card.cover ? <Thumb file={card.cover} /> : null}
        </View>
        <View style={styles.listBody}>
          <View style={styles.nameLine}>
            <Text numberOfLines={1} style={[type.body, styles.name, { color: colors.ink }]}>
              {albumName(card)}
            </Text>
            <SiteTag album={card} />
          </View>
          <Text numberOfLines={1} style={[type.small, styles.numbers, { color: colors.ink2 }]}>
            {counted(card.files, "file")} · {formatBytes(card.bytes)}
          </Text>
        </View>
        <ChevronIcon color={colors.ink3} size={16} />
      </PressGround>
    ),
    [colors, openRow, ready],
  );

  const scrolled = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      geometry.current.offset = event.nativeEvent.contentOffset.y;
      onScroll(event);
    },
    [onScroll],
  );

  const filesCount = saved?.listing.files.length ?? 0;
  const smoothedNote = saved && saved.smoothed > 0 ? `, ${saved.smoothed} smoothed` : "";
  const summary =
    saved && filesCount > 0
      ? `${counted(cards.length, "account")}, ${counted(filesCount, "file")}${smoothedNote} · ${formatBytes(saved.bytes)}`
      : null;

  const views = <Segmented label="View as" value={prefs.view} options={VIEWS} onChange={setView} dense={material} />;
  // As in the Library, so that Offline leaves each of these where it was.
  const aside = (
    <View style={styles.aside}>
      <OfflineTag on />
      {material ? views : null}
    </View>
  );
  const titleOf = (measured: boolean) => (
    <View
      style={[list ? styles.listTitleBlock : styles.titleBlock, { paddingTop: top }]}
      onLayout={measured ? (event) => (geometry.current.header = event.nativeEvent.layout.height) : undefined}
    >
      <LargeTitle title="Library" subtitle={summary} inset={false} aside={aside} />
      {cards.length > 1 ? (
        <View style={list ? styles.listSearch : styles.gridSearch}>
          <FindField label="Find an account" value={query} onChange={setQuery} />
        </View>
      ) : null}
    </View>
  );

  const nothing = (
    <View style={list ? styles.listEmpty : styles.gridEmpty}>
      <Text style={[type.body, { color: colors.ink2 }]}>{cards.length === 0 ? "Nothing kept on this phone yet." : "No account with saved media has that name."}</Text>
      {cards.length === 0 ? <SecondaryButton label="Choose what to keep" onPress={() => openScreen("/storage-kept")} /> : null}
    </View>
  );

  const choose = afterClosing(() => setMenu(false));
  const emptySet = useMemo<ReadonlySet<string>>(() => new Set(), []);

  return (
    <Screen
      header={
        <Header quiet start={material ? undefined : views}>
          <TextButton menu accessibilityLabel="Offline options" icon={<MoreIcon color={colors.accent} />} onPress={() => setMenu(true)} />
        </Header>
      }
    >
      <View style={styles.fill} onLayout={(event) => (geometry.current.view = event.nativeEvent.layout.height)}>
        {list ? (
          <FlashList
            data={ranked}
            keyExtractor={cardKey}
            renderItem={renderListRow}
            maintainVisibleContentPosition={STAY_PUT}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            onScroll={scrolled}
            scrollEventThrottle={16}
            contentContainerStyle={{ paddingBottom: bottomSpace }}
            refreshControl={pullToRefresh}
            ListHeaderComponent={titleOf(false)}
            ListEmptyComponent={nothing}
          />
        ) : (
          <GestureDetector gesture={zoom.pinch}>
            <View style={styles.fill} collapsable={false}>
              <Animated.View style={[styles.fill, zoom.listStyle]}>
                <FlashList
                  key={zoom.listKey}
                  ref={zoom.list}
                  onLoad={zoom.onListLoad}
                  {...zoom.startAt}
                  data={ranked}
                  numColumns={layout.columns}
                  keyExtractor={cardKey}
                  renderItem={renderCard}
                  maintainVisibleContentPosition={STAY_PUT}
                  scrollEnabled={!zoom.pinching}
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode="on-drag"
                  onTouchStart={interruptLandings}
                  onScrollBeginDrag={interruptLandings}
                  onScroll={scrolled}
                  scrollEventThrottle={16}
                  contentContainerStyle={{ paddingHorizontal: layout.listInset, paddingBottom: bottomSpace }}
                  refreshControl={pullToRefresh}
                  ListHeaderComponent={titleOf(true)}
                  ListEmptyComponent={nothing}
                />
              </Animated.View>
              {zoom.morph ? <CardMorph morph={zoom.morph} header={titleOf(false)} fresh={emptySet} paused={emptySet} /> : null}
            </View>
          </GestureDetector>
        )}
      </View>
      <Menu open={menu} onClose={() => setMenu(false)}>
        <SheetHeading>Sort accounts by</SheetHeading>
        {LIST_SORTS.map((option) => (
          <SheetRow
            key={option.value}
            label={option.label}
            icon={LIBRARY_ICONS[option.value]}
            checked={sort === option.value}
            onPress={choose(() => setSort(option.value))}
          />
        ))}
      </Menu>
    </Screen>
  );
}

const styles = StyleSheet.create({
  aside: { flexDirection: "row", alignItems: "center", gap: space.small },
  fill: { flex: 1 },
  titleBlock: { paddingHorizontal: 7 },
  listTitleBlock: { paddingHorizontal: space.screen },
  gridSearch: { marginHorizontal: -space.screen + 7, marginBottom: space.tight },
  listSearch: { marginHorizontal: -space.screen, marginBottom: space.tight },
  gridEmpty: { alignItems: "flex-start", gap: space.medium, paddingHorizontal: 7, paddingTop: space.small },
  listEmpty: { alignItems: "flex-start", gap: space.medium, paddingHorizontal: space.screen, paddingTop: space.small },
  listRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.medium,
    minHeight: TOUCH + 12,
    paddingHorizontal: space.screen,
    paddingVertical: space.small,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  listCover: { width: 48, height: 48, borderRadius: 8, overflow: "hidden" },
  nameLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1 },
  listBody: { flex: 1, gap: 2 },
  numbers: { fontVariant: ["tabular-nums"] },
});

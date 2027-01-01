import { FlashList } from "@shopify/flash-list";
import { router, useIsFocused } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent, ViewInstance } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import type { Rect } from "@grabberx/shared/lib/motion-core";
import { driveWaitWords } from "../../../core/drive-access";
import { tileSize } from "../../../core/grid-geometry";
import { counted } from "../../../core/look";
import { accountView, albumCards, albumStories, COLUMN_CHOICES, isNewAlbum, sortCards } from "../../../core/library";
import type { AlbumCard } from "../../../core/library";
import { act } from "../../../core/api";
import { updatedAllMessage, updatedHereMessage } from "../../../core/runs";
import { updateOnPhone } from "../../../state/phone";
import { useUpdatesHere } from "../../../state/use-updates-here";
import type { UpdateAnswer } from "../../../state/phone";
import { AccountList, COVER_RADIUS, rowCovers } from "../../../gallery/account-list";
import { useAccountMenu } from "../../../gallery/account-menu";
import { AlbumCardView, PRESSED } from "../../../gallery/album-card";
import { CardMorph } from "../../../gallery/card-morph";
import { liftOff, useAlbumHome } from "../../../gallery/use-album-flight";
import { CardReflow, CardsMoving, useCardFlip } from "../../../gallery/use-card-flip";
import { LibraryMenu } from "../../../gallery/menus";
import { NewButton, UpdatesButton } from "../../../gallery/updates-button";
import { OfflineTag } from "../../../gallery/offline-tag";
import { askNewFolder } from "../../../gallery/own-files-sheet";
import { useDeletedFolderNotice } from "../../../gallery/use-delete-folder";
import { thumbOf } from "../../../gallery/thumb";
import { useCardZoom } from "../../../gallery/use-card-zoom";
import { useDrive } from "../../../state/drive";
import { useLibrary } from "../../../state/library-context";
import { useNewKeys } from "../../../state/new-posts";
import { useAct } from "../../../state/use-pc";
import { useUpdates } from "../../../state/use-updates";
import { rememberAnchor } from "../../../ui/anchor";
import { PrimaryButton, TextButton } from "../../../ui/controls";
import { useOutbox } from "../../../state/outbox";
import { useQueue } from "../../../state/pc-queue";
import { mayOpen, openScreen } from "../../../ui/go";
import { Segmented } from "../../../ui/group";
import { interruptLandings, windowRect } from "../../../ui/flight";
import { Header, LargeTitle } from "../../../ui/header";
import { useLook } from "../../../ui/look";
import { GridIcon, ListIcon, MoreIcon } from "../../../ui/icons";
import { NOTICE_SPACE, ProblemNotice } from "../../../ui/bars";
import { tick } from "../../../ui/menu-finger";
import { Screen, usePullRefresh, useTopSpace } from "../../../ui/screen";
import { useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { space, type, useColors, useShape } from "../../../ui/theme";
import { Text } from "../../../ui/text";
import { Loading } from "../../../ui/loading";

const cardKey = (card: AlbumCard) => card.folder;
const NONE_MOVING: ReadonlySet<string> = new Set();
// An album that moves to the front must not take the scroll position with it.
const STAY_PUT = { disabled: true };
/** The PC's "View as" switch. */
const VIEWS = [
  { value: "grid" as const, label: "Grid", icon: (color: string) => <GridIcon color={color} size={20} /> },
  { value: "list" as const, label: "List", icon: (color: string) => <ListIcon color={color} size={20} /> },
];

export default function LibraryScreen() {
  const { listing, offline, prefs, problem, refreshing, refresh, session, thumbs, setView, setHomeColumns } = useLibrary();
  const list = prefs.view === "list";
  const covers = useRef(new Map<string, ViewInstance>());
  const colors = useColors();
  const shape = useShape();
  const { material } = useLook();
  const { width } = useWindowDimensions();
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const onScroll = useTabScroll();
  const pc = useAct();
  const [menu, setMenu] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const asked = [...useQueue(), ...useOutbox()].filter((entry) => entry.state !== "waiting").length;
  const pullToRefresh = usePullRefresh(refresh);
  // How many accounts have something to bring, and which covers say Paused.
  const { count: updatesCount, check, paused, accounts, updates } = useUpdates();
  // A held cover opens the same account menu as a list row. The list view keeps its own, with its own states.
  const accountMenu = useAccountMenu(pc, {
    pausedOf: (folder) => (accounts ? paused.has(folder) : undefined),
    mixedOf: (folder) => accounts?.find((account) => account.folder === folder)?.mixedSites,
    needsAccountOf: (folder) => accounts?.find((account) => account.folder === folder)?.needsAccount === true,
    onChanged: () => void updates.reload(),
  });
  const showMenu = useRef(accountMenu.show);
  showMenu.current = accountMenu.show;
  const hold = useCallback((card: AlbumCard) => {
    if (zoomRef.current.justPinched()) return;
    tick();
    rememberAnchor(covers.current.get(card.folder) ?? null);
    showMenu.current(card.folder);
  }, []);

  const cards = useMemo(() => (listing ? albumCards(listing) : []), [listing]);
  // Covers don't order by file count.
  const sort = !list && prefs.sort === "files" ? "opened" : prefs.sort;
  // Opening an album moves its card to the front. That reaches this screen once the album has faded in over the cards,
  // as `HeldLibrary` keeps it still until then.
  const sorted = useMemo(() => sortCards(cards, sort, prefs.openedAt, prefs.views), [cards, sort, prefs.openedAt, prefs.views]);
  const focused = useIsFocused();
  // Albums with files that came in since they were last opened.
  const unseen = useNewKeys();
  const fresh = useMemo(() => new Set(cards.filter((card) => isNewAlbum(card, prefs.seen, unseen)).map((card) => card.folder)), [cards, prefs.seen, unseen]);
  const newCount = useMemo(() => [...(unseen?.values() ?? [])].reduce((sum, keys) => sum + keys.size, 0), [unseen]);
  const files = listing?.files.length ?? 0;
  const summary = listing ? `${counted(cards.length, "account")}, ${counted(files, "file")}` : null;
  useDeletedFolderNotice(pc);
  const here = useUpdatesHere();
  const updateAll = () =>
    void pc.perform<UpdateAnswer>(
      "update",
      (session) => (here ? updateOnPhone() : act(session, { action: "accounts.update" })),
      (done) => (here ? updatedHereMessage : updatedAllMessage)(done.started, done.skipped),
    );

  const grouped = prefs.groupPosts;
  const flights = prefs.albumTransition === "flight";
  const media = useRef({ session, thumbs, offline: problem?.kind === "unreachable", width, radius: shape.cover, listing, grouped, flights });
  media.current = { session, thumbs, offline: problem?.kind === "unreachable", width, radius: shape.cover, listing, grouped, flights };
  // Sorting a big album into months takes a moment, so it starts while the finger is still down. The album gets the
  // same answer back.
  const ready = useCallback((card: AlbumCard) => {
    const { listing, grouped } = media.current;
    if (listing) accountView(listing, card.folder, { stories: albumStories(listing, card.folder).view, grouped });
  }, []);
  /** Opens the album, its cover flying in from `rect`, where it is drawn now, when there is one. Both views open so. */
  const fly = useCallback((card: AlbumCard, rect: Rect | null, radius: number) => {
    // Before the cover lifts off: a second tap's copy would take the first one's place and never land.
    if (!mayOpen()) return;
    const { session, thumbs, offline, width, flights } = media.current;
    if (flights && rect && card.cover && session) {
      liftOff({
        folder: card.folder,
        fileId: card.cover.id,
        rect,
        source: thumbOf(card.cover, session, thumbs, offline),
        radius,
        size: tileSize(width, Math.min(...COLUMN_CHOICES)),
      });
    }
    router.push({ pathname: "/account/[name]", params: { name: card.folder } });
  }, []);
  const open = useCallback(
    async (card: AlbumCard, pressed: SharedValue<number>) => {
      if (zoomRef.current.justPinched()) return;
      const { session, radius, flights } = media.current;
      if (!flights) return fly(card, null, 0);
      const inset = zoomRef.current.layout.cardInset;
      const box = card.cover && session ? await windowRect(covers.current.get(card.folder) ?? null) : null;
      if (!box) return fly(card, null, 0);
      // The card is still shrunk a little under the finger (PressScale, about its middle): the copy starts where the
      // cover is drawn now, so it lifts off without a jump.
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
  const { height } = useWindowDimensions();
  useAlbumHome({
    cover: (folder) => {
      const cover = cards.find((card) => card.folder === folder)?.cover;
      if (!cover || !session) return null;
      const source = thumbOf(cover, session, thumbs, problem?.kind === "unreachable");
      return { fileId: cover.id, source, radius: list ? COVER_RADIUS : shape.cover, size: list ? 0 : zoomRef.current.layout.cover };
    },
    find: async (folder) => {
      const box = await windowRect((list ? rowCovers : covers.current).get(folder) ?? null);
      if (!box) return null;
      const inset = list ? 0 : zoomRef.current.layout.cardInset;
      const side = box.width - 2 * inset;
      const middle = box.top + side / 2;
      return middle > top && middle < height - tabSpace ? { left: box.left + inset, top: box.top, width: side, height: side } : null;
    },
  });
  // A new order moves the cards on screen to their new places, as the PC's useCardFlip does.
  const geometry = useRef({ header: 0, offset: 0, view: 0 });
  const bottomSpace = tabSpace + NOTICE_SPACE;
  const zoom = useCardZoom({
    cards: sorted,
    columns: prefs.homeColumns,
    width,
    mode: prefs.pinchMode,
    enabled: !list && sorted.length > 0,
    frame: () => ({ header: geometry.current.header, view: geometry.current.view, bottom: bottomSpace }),
    offset: () => geometry.current.offset,
    onColumns: setHomeColumns,
  });
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const { layout } = zoom;
  const renderCard = useCallback(
    ({ item }: { item: AlbumCard }) => (
      <AlbumCardView
        card={item}
        layout={layout}
        covers={covers.current}
        fresh={fresh.has(item.folder)}
        paused={paused.has(item.folder)}
        onPress={open}
        onPressIn={ready}
        onHold={hold}
      />
    ),
    [open, ready, hold, layout, fresh, paused],
  );
  const flip = useCardFlip(
    sorted,
    () => ({ ...geometry.current, height: layout.height, width: layout.cardWidth, inset: layout.listInset, columns: layout.columns }),
    focused && !list,
  );
  const moving = flip.reflow?.moving ?? NONE_MOVING;
  // What redraws the cards on screen, besides the list's own data.
  const drawn = useMemo(() => ({ moving, fresh, paused }), [moving, fresh, paused]);
  const scrolled = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      geometry.current.offset = event.nativeEvent.contentOffset.y;
      onScroll(event);
    },
    [onScroll],
  );
  const copies = useRef(new Map<string, ViewInstance>());
  const drawMoving = useCallback(
    (card: AlbumCard) => (
      <AlbumCardView card={card} layout={layout} covers={copies.current} fresh={fresh.has(card.folder)} paused={paused.has(card.folder)} onPress={() => {}} />
    ),
    [layout, fresh, paused],
  );

  const views = <Segmented label="View as" value={prefs.view} options={VIEWS} onChange={setView} dense={material} />;
  // Material's bar keeps its start for the name, once the title has scrolled away.
  const aside = (
    <View style={styles.aside}>
      <OfflineTag on={false} />
      {material ? views : null}
    </View>
  );
  const titleOf = (measured: boolean) => (
    <View
      style={[styles.titleBlock, { paddingTop: top }]}
      onLayout={measured ? (event) => (geometry.current.header = event.nativeEvent.layout.height) : undefined}
    >
      <LargeTitle title="Library" subtitle={summary} inset={false} aside={aside} />
    </View>
  );
  const title = titleOf(true);
  // Without its PC, an empty library says what it waits for.
  const drive = useDrive();
  const awayWords =
    problem?.kind === "unreachable" ? ((offline ? null : driveWaitWords(drive)) ?? "Your PC isn't answering, and nothing of your library is on this phone yet.") : null;
  const nothing = awayWords ? (
      <Text style={[type.body, styles.emptyText, { color: colors.ink2 }]}>{awayWords}</Text>
    ) : !listing && refreshing ? (
      <View style={styles.empty}>
        <Loading />
        <Text style={[type.body, { color: colors.ink2 }]}>Reading your library</Text>
      </View>
    ) : listing && !problem ? (
      <View style={styles.first}>
        <Text accessibilityRole="header" style={[type.title, { color: colors.ink }]}>
          Your library is empty
        </Text>
        <Text style={[type.body, { color: colors.ink2 }]}>Every account you download becomes an album here.</Text>
        <PrimaryButton label="Download an account" onPress={() => router.navigate({ pathname: "/download", params: { type: String(Date.now()) } })} />
      </View>
    ) : null;

  return (
    <Screen
      header={
        <Header start={material ? undefined : views}>
          <NewButton count={newCount} />
          <UpdatesButton count={updatesCount} checking={check?.status === "checking"} />
          <TextButton menu accessibilityLabel="Library options" icon={<MoreIcon color={colors.accent} />} onPress={() => setMenu(true)} />
        </Header>
      }
      floating={<ProblemNotice message={pc.message ?? (asked > 0 ? { text: `Your PC asks about ${counted(asked, "change")} you made while it was away.`, action: { label: "Look", onPress: () => openScreen("/waiting") } } : null)} />}
    >
      <View style={styles.fill} onLayout={(event) => (geometry.current.view = event.nativeEvent.layout.height)}>
        {list ? (
          <AccountList
            cards={sorted}
            summary={summary}
            aside={aside}
            top={top}
            empty={nothing}
            pc={pc}
            choosing={choosing}
            onChoosing={setChoosing}
            onOpen={fly}
            onPressIn={ready}
            onScroll={onScroll}
            refreshControl={pullToRefresh}
          />
        ) : (
          <GestureDetector gesture={zoom.pinch}>
            <View style={styles.fill} collapsable={false}>
              <Animated.View style={[styles.fill, zoom.listStyle]}>
                <CardsMoving value={moving}>
                  <FlashList
                    key={zoom.listKey}
                    ref={zoom.list}
                    onLoad={zoom.onListLoad}
                    {...zoom.startAt}
                    data={sorted}
                    numColumns={layout.columns}
                    keyExtractor={cardKey}
                    renderItem={renderCard}
                    extraData={drawn}
                    maintainVisibleContentPosition={STAY_PUT}
                    scrollEnabled={!zoom.pinching}
                    onTouchStart={interruptLandings}
                    onScrollBeginDrag={interruptLandings}
                    onScroll={scrolled}
                    scrollEventThrottle={16}
                    contentContainerStyle={{ paddingHorizontal: layout.listInset, paddingBottom: bottomSpace }}
                    refreshControl={pullToRefresh}
                    ListHeaderComponent={title}
                    ListEmptyComponent={nothing}
                  />
                </CardsMoving>
              </Animated.View>
              {zoom.morph ? <CardMorph morph={zoom.morph} header={titleOf(false)} fresh={fresh} paused={paused} /> : null}
              <CardReflow reflow={flip.reflow} width={layout.cardWidth} onDone={flip.done} renderCard={drawMoving} />
            </View>
          </GestureDetector>
        )}
      </View>
      <LibraryMenu open={menu} onClose={() => setMenu(false)} busy={pc.busy !== null} onUpdateAll={updateAll} onNewFolder={() => askNewFolder(pc.say)} onSelect={list && sorted.length > 0 ? () => setChoosing(true) : null} />
      {list ? null : accountMenu.sheets}
    </Screen>
  );
}
const styles = StyleSheet.create({
  fill: { flex: 1 },
  titleBlock: { paddingHorizontal: 7 },
  aside: { flexDirection: "row", alignItems: "center", gap: space.small },
  empty: { alignItems: "center", gap: 12, paddingTop: 48 },
  emptyText: { paddingHorizontal: 7 },
  first: { alignItems: "flex-start", gap: space.medium, paddingHorizontal: 7, paddingTop: space.section },
});

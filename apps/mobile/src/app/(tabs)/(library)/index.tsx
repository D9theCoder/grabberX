import { FlashList } from "@shopify/flash-list";
import { router, useIsFocused } from "expo-router";
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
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
import { whyNotAdd } from "../../../core/own-files";
import { updatedAllMessage, updatedHereMessage } from "../../../core/runs";
import { updateOnPhone } from "../../../state/phone";
import { useUpdatesHere } from "../../../state/use-updates-here";
import type { UpdateAnswer } from "../../../state/phone";
import { useBarScroll } from "../../../ui/bar-title";
import { AccountList, COVER_RADIUS, rowCovers } from "../../../gallery/account-list";
import { useAccountMenu } from "../../../gallery/account-menu";
import { AlbumCardView, PRESSED } from "../../../gallery/album-card";
import { CardMorph } from "../../../gallery/card-morph";
import { liftOff, useAlbumHome } from "../../../gallery/use-album-flight";
import { CardReflow, CardsMoving, useCardFlip } from "../../../gallery/use-card-flip";
import { LibraryMenu } from "../../../gallery/menus";
import { NewButton, UpdatesButton } from "../../../gallery/updates-button";
import { askNewFolder } from "../../../gallery/own-files-sheet";
import { useDeletedFolderNotice } from "../../../gallery/use-delete-folder";
import { thumbOf } from "../../../gallery/thumb";
import { useCardZoom } from "../../../gallery/use-card-zoom";
import { useDrive } from "../../../state/drive";
import { useLibrary } from "../../../state/library-context";
import { useNewKeys } from "../../../state/new-posts";
import { InSight, useAct } from "../../../state/use-pc";
import { useUpdates } from "../../../state/use-updates";
import { rememberAnchor } from "../../../ui/anchor";
import { SecondaryButton, TextButton } from "../../../ui/controls";
import { mayOpen } from "../../../ui/go";
import { Segmented } from "../../../ui/group";
import { interruptLandings, windowRect } from "../../../ui/flight";
import { Header, LargeTitle } from "../../../ui/header";
import { Kept } from "../../../ui/kept-screens";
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
/** The Library is on screen this long before its other view is built. */
const OTHER_VIEW_MS = 2500;
// An album that moves to the front must not take the scroll position with it.
const STAY_PUT = { disabled: true };
/** The PC's "View as" switch. */
const VIEWS = [
  { value: "grid" as const, label: "Grid", icon: (color: string) => <GridIcon color={color} size={20} /> },
  { value: "list" as const, label: "List", icon: (color: string) => <ListIcon color={color} size={20} /> },
];

export default function LibraryScreen() {
  const { access, listing, offline, prefs, problem, refreshing, refresh, session, thumbs, setView, setHomeColumns } = useLibrary();
  const [view, setShownView] = useState(prefs.view);
  const list = view === "list";
  // Both views are kept, so that a switch only shows the other one. That one is built once the first has long been there.
  const [both, setBoth] = useState(false);
  const chooseView = useCallback(
    (next: typeof view) => {
      setShownView(next);
      setBoth(true);
      // Written down apart from the switch itself, as everything that reads the preferences draws again for it.
      startTransition(() => setView(next));
    },
    [setView],
  );
  useEffect(() => {
    if (both) return;
    let idle = 0;
    const timer = setTimeout(() => (idle = requestIdleCallback(() => startTransition(() => setBoth(true)))), OTHER_VIEW_MS);
    return () => {
      clearTimeout(timer);
      cancelIdleCallback(idle);
    };
  }, [both]);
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
  const pullToRefresh = usePullRefresh(refresh);
  // The Updates button's count, and which covers say Paused.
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
  const gridSort = prefs.sort === "files" ? "opened" : prefs.sort;
  // Opening an album moves its card to the front. That reaches this screen once the album has faded in over the cards,
  // as `HeldLibrary` keeps it still until then.
  const sorted = useMemo(() => sortCards(cards, gridSort, prefs.openedAt, prefs.views), [cards, gridSort, prefs.openedAt, prefs.views]);
  const listed = useMemo(() => (gridSort === prefs.sort ? sorted : sortCards(cards, prefs.sort, prefs.openedAt, prefs.views)), [sorted, cards, gridSort, prefs.sort, prefs.openedAt, prefs.views]);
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
  const listOffset = useRef(0);
  const listScrolled = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      listOffset.current = event.nativeEvent.contentOffset.y;
      onScroll(event);
    },
    [onScroll],
  );
  // Material's bar has the title or not by the view that is now in front.
  const nameBar = useBarScroll();
  useEffect(() => nameBar?.(list ? listOffset.current : geometry.current.offset), [list, nameBar]);
  const copies = useRef(new Map<string, ViewInstance>());
  const drawMoving = useCallback(
    (card: AlbumCard) => (
      <AlbumCardView card={card} layout={layout} covers={copies.current} fresh={fresh.has(card.folder)} paused={paused.has(card.folder)} onPress={() => {}} />
    ),
    [layout, fresh, paused],
  );

  const views = <Segmented label="View as" value={view} options={VIEWS} onChange={chooseView} dense={material} />;
  // Material's bar keeps its start for the name, once the title has scrolled away.
  const aside = material ? views : undefined;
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
        <Text style={[type.body, styles.emptyText, { color: colors.ink2 }]}>Nothing downloaded yet.</Text>
        <SecondaryButton
          label="New folder"
          onPress={() => {
            const why = whyNotAdd(false, access);
            if (why) pc.say(why, true);
            else askNewFolder(pc.say);
          }}
        />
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
      floating={<ProblemNotice message={pc.message} />}
    >
      <View style={styles.fill} onLayout={(event) => (geometry.current.view = event.nativeEvent.layout.height)}>
        {list || both ? (
          <LibraryView shown={list}>
            <AccountList
              shown={list}
              cards={listed}
              summary={summary}
              aside={aside}
              top={top}
              empty={nothing}
              pc={pc}
              onOpen={fly}
              onPressIn={ready}
              onScroll={listScrolled}
              refreshControl={pullToRefresh}
            />
          </LibraryView>
        ) : null}
        {!list || both ? (
          <LibraryView shown={!list}>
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
          </LibraryView>
        ) : null}
      </View>
      <LibraryMenu open={menu} onClose={() => setMenu(false)} busy={pc.busy !== null} onUpdateAll={updateAll} onNewFolder={() => askNewFolder(pc.say)} />
      {list ? null : accountMenu.sheets}
    </Screen>
  );
}

/** One of the Library's two views. Out of sight it keeps its rows, its place and its pictures. */
function LibraryView({ shown, children }: { shown: boolean; children: ReactNode }) {
  return (
    <InSight value={shown}>
      <Kept style={[StyleSheet.absoluteFill, { opacity: shown ? 1 : 0 }]} importantForAccessibility={shown ? "auto" : "no-hide-descendants"}>
        <View style={StyleSheet.absoluteFill} pointerEvents={shown ? "auto" : "none"}>
          {children}
        </View>
      </Kept>
    </InSight>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  titleBlock: { paddingHorizontal: 7 },
  empty: { alignItems: "center", gap: 12, paddingTop: 48 },
  emptyText: { paddingHorizontal: 7 },
  first: { alignItems: "flex-start", gap: space.medium },
});

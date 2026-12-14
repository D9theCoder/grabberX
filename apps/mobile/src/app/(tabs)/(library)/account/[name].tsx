import { FlashList } from "@shopify/flash-list";
import { router, useFocusEffect, useLocalSearchParams, useNavigation } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { BackHandler, StyleSheet, useWindowDimensions, View } from "react-native";
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { GestureDetector, useSimultaneousGestures } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import { fileIdOf, pruneSections, tileIds, toggleIds, viewerFiles } from "@grabberx/shared/gallery/sections";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import type { GalleryFilter, GallerySort } from "@grabberx/shared/lib/gallery";
import { PHONE_PERMISSION_LABEL } from "@grabberx/shared/lib/mobile-actions";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { siteDef } from "@grabberx/shared/lib/sites";
import { accountView, filesByAccount, FILTERS, SORTS } from "../../../../core/library";
import type { AccountView, GridRow } from "../../../../core/library";
import { act, fetchPaused } from "../../../../core/api";
import { needs } from "../../../../core/runs";
import { beginSweep, sweepTo, tileAt } from "../../../../core/selection";
import type { Sweep } from "../../../../core/selection";
import { GridMorph, GridReflow } from "../../../../gallery/grid-morph";
import { AccountMenu } from "../../../../gallery/menus";
import { useMonthPill } from "../../../../gallery/month-pill";
import { useAlbumFlight } from "../../../../gallery/use-album-flight";
import { MONTH_HEIGHT, Tile, TileRow, useTileSkin } from "../../../../gallery/tile";
import { useFileActions } from "../../../../gallery/use-file-actions";
import { KEEPS_NO_PLACE, useGrid } from "../../../../gallery/use-grid";
import { usePrepareTile } from "../../../../gallery/use-prepare-tile";
import { useSelectGesture } from "../../../../gallery/use-select-gesture";
import { Viewer } from "../../../../gallery/viewer";
import { useLibrary } from "../../../../state/library-context";
import { useShare } from "../../../../state/share";
import { useAccountRuns } from "../../../../state/use-account-runs";
import { useAct, usePc } from "../../../../state/use-pc";
import { useSettled } from "../../../../ui/apple-stack";
import type { StackNavigation } from "../../../../ui/apple-stack";
import { ActionBar } from "../../../../ui/bars";
import { TextButton } from "../../../../ui/controls";
import { Segmented } from "../../../../ui/group";
import type { SegmentOption } from "../../../../ui/group";
import { Header, LargeTitle, SelectHeader } from "../../../../ui/header";
import { MoreIcon, RefreshIcon, SaveIcon, ShareIcon, StarIcon, TrashIcon } from "../../../../ui/icons";
import { useLook } from "../../../../ui/look";
import { AllFilesIcon, FavoriteIcon, FilmIcon, NewestIcon, OldestIcon, PhotoIcon } from "../../../../ui/menu-icons";
import { Portal } from "../../../../ui/portal";
import { NOTICE_SPACE, ProblemNotice } from "../../../../ui/bars";
import { PromptSheet } from "../../../../ui/overlays";
import { Screen, usePullRefresh, useTopSpace } from "../../../../ui/screen";
import { SectionBar } from "../../../../ui/section-bar";
import { SelectionBar } from "../../../../ui/bars";
import { useHideTabs, useTabScroll, useTabSpace } from "../../../../ui/tab-space";
import { Text } from "../../../../ui/text";
import { space, type, useColors } from "../../../../ui/theme";

const NOTHING: ReadonlySet<string> = new Set();
/** After the way into an album has played. */
const OPENED_AFTER_MS = 600;

type MonthRow = Extract<GridRow, { type: "month" }>;

const ICON = 20;
const FILTER_ICONS: Record<GalleryFilter, (color: string) => ReactNode> = {
  all: (color) => <AllFilesIcon color={color} size={ICON} />,
  photos: (color) => <PhotoIcon color={color} size={ICON} />,
  videos: (color) => <FilmIcon color={color} size={ICON} />,
  favorites: (color) => <FavoriteIcon color={color} size={ICON} />,
};
/** The type filter in words, when there is room for them beside the sort. */
const FILTER_WORDS: SegmentOption<GalleryFilter>[] = FILTERS;
const FILTER_SHAPES: SegmentOption<GalleryFilter>[] = FILTERS.map((option) => ({ ...option, icon: FILTER_ICONS[option.value] }));
/** The sort shares the filter's row, so it is drawn as icons; the words are what a screen reader says. */
const SORT_ICONS: SegmentOption<GallerySort>[] = SORTS.map((option) => ({
  ...option,
  spoken: `${option.label} first`,
  icon: (color) => (option.value === "newest" ? <NewestIcon color={color} size={ICON} /> : <OldestIcon color={color} size={ICON} />),
}));

const rowKey = (row: GridRow) => row.key;
const rowType = (row: GridRow) => row.type;

export default function AccountScreen() {
  const { name } = useLocalSearchParams<{ name: string }>();
  const { listing, refresh, markOpened, prefs, setColumns, access, changed } = useLibrary();
  // The filter keeps its words while they fit beside the sort; past that it turns to icons too.
  const [fit, setFit] = useState({ row: 0, words: 0, sort: 0 });
  const measure = (key: keyof typeof fit) => (event: LayoutChangeEvent) => {
    const value = Math.ceil(event.nativeEvent.layout.width);
    setFit((current) => (current[key] === value ? current : { ...current, [key]: value }));
  };
  const filterIcons = fit.row > 0 && fit.words > 0 && fit.words + space.small + fit.sort > fit.row;
  const columns = prefs.columns;
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const tabScrolled = useTabScroll();
  const pc = useAct();
  const { runs, reload: reloadRuns } = useAccountRuns();
  const running = runs.get(name);
  const updateLabel = running === undefined ? "Update" : running === "queued" ? "Queued" : "Running";
  const paused = usePc(
    `paused:${name}`,
    (session) => fetchPaused(session, name),
    () => null,
  );
  const [renaming, setRenaming] = useState(false);
  const colors = useColors();
  const { glass } = useLook();
  const skin = useTileSkin();
  const { width } = useWindowDimensions();
  const actions = useFileActions();
  const [filter, setFilter] = useState<GalleryFilter>("all");
  const [sort, setSort] = useState<GallerySort>("newest");
  const [menu, setMenu] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(NOTHING);
  const pullToRefresh = usePullRefresh(refresh, !selecting);
  const [holding, setHolding] = useState<number | null>(null);
  const [barHeight, setBarHeight] = useState(0);
  // The viewer keeps the files it opened with, so a refresh underneath can't change what is on screen.
  const [open, setOpen] = useState<{ view: AccountView; index: number; visit: number; generation: number } | null>(null);
  // A tile tapped while the last viewer is still leaving gets a viewer of its own.
  const visits = useRef(0);
  const sweep = useRef<Sweep | null>(null);
  const swept = useRef(-1);

  // Noted once the album is in: it redraws every screen, which would hold up the way in. Not cancelled on the way out,
  // as an album left at once was still opened.
  useEffect(() => {
    setTimeout(() => markOpened(name), OPENED_AFTER_MS);
  }, [name, markOpened]);

  const grouped = prefs.groupPosts;
  const view = useMemo(
    () => (listing ? accountView(listing, name, { filter, sort, grouped }) : null),
    [listing, name, filter, sort, grouped],
  );
  const grid = useGrid({ view, columns, width, topInset: top, bottomInset: tabSpace, onColumns: setColumns });
  const { size, onScroll: gridScrolled } = grid;
  const month = useMonthPill(grid, top);
  const { follow } = month;
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      tabScrolled(event, gridScrolled(event));
      follow();
    },
    [gridScrolled, tabScrolled, follow],
  );
  const tiles = useMemo(() => view?.sections.flatMap((section) => section.tiles) ?? [], [view]);
  const total = useMemo(() => {
    const own = (listing && filesByAccount(listing).get(name)) ?? [];
    return { files: own.length, bytes: own.reduce((sum, file) => sum + file.size, 0) };
  }, [listing, name]);
  const favorites = useMemo(() => new Set(listing?.accounts.find((account) => account.folder === name)?.favorites), [listing, name]);

  const stopSelecting = useCallback(() => {
    setSelecting(false);
    setSelected(NOTHING);
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!selecting) return;
      const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
        stopSelecting();
        return true;
      });
      return () => subscription.remove();
    }, [selecting, stopSelecting]),
  );

  // The action bar takes the tab bar's place while selecting.
  useHideTabs(selecting);

  // A file that left the view leaves the selection too.
  useEffect(() => {
    setSelected((current) => {
      if (current.size === 0) return current;
      const shown = new Set(view?.files.map((file) => file.id));
      const kept = [...current].filter((id) => shown.has(id));
      return kept.length === current.size ? current : new Set(kept);
    });
  }, [view]);

  const select = useSelectGesture({
    selecting,
    height: () => grid.scroll.current.height,
    topInset: top,
    tileAt: (x, y) => {
      const inGrid = grid.scroll.current.offset + y - grid.scroll.current.header;
      return inGrid < 0 ? null : tileAt(grid.rows, grid.tops, grid.metrics, x, inGrid);
    },
    onStart: (index) => {
      sweep.current = beginSweep(tiles, selected, selecting, index);
      swept.current = index;
      setSelecting(true);
      setSelected(sweepTo(tiles, sweep.current, index));
    },
    onSweep: (index) => {
      // The finger reports many times over one tile, and each selection change redraws the grid.
      if (!sweep.current || swept.current === index) return;
      swept.current = index;
      setSelected(sweepTo(tiles, sweep.current, index));
    },
    onHolding: setHolding,
    scrollBy: (delta) => {
      // Clamped at the end too: past it the list stops and reports no scroll, so the offset would run on unchecked
      // and every tile found from it afterwards would be the wrong one.
      const end = grid.maxScroll(NOTICE_SPACE + (selecting ? barHeight : tabSpace));
      const offset = Math.max(0, Math.min(end, grid.scroll.current.offset + delta));
      if (offset === grid.scroll.current.offset) return;
      grid.scroll.current.offset = offset;
      grid.list.current?.scrollToOffset({ offset, animated: false });
    },
  });
  const gesture = useSimultaneousGestures(select.gesture, grid.pinch);
  const navigation = useNavigation<StackNavigation>();
  useAlbumFlight(name, view, grid, navigation);
  // Rows off the screen wait for the way in, which the ones on it already make heavy.
  const settled = useSettled();

  // Tiles are memoized, so what they call must not change from one render to the next.
  const press = useRef<(index: number) => void>(() => {});
  press.current = (index) => {
    if (!view || select.justDragged() || grid.justPinched()) return;
    if (selecting) {
      const tile = tiles[index];
      if (tile) setSelected((current) => toggleIds(current, tileIds(tile)));
      return;
    }
    const file = view.files.findIndex((candidate) => candidate.tile === index);
    if (file >= 0) setOpen({ view, index: file, visit: ++visits.current, generation: 0 });
  };
  const onPressTile = useCallback((index: number) => press.current(index), []);
  const prepareTile = usePrepareTile(view);

  const renderMonth = useCallback(
    (row: MonthRow) => (
      <SectionBar style={styles.month}>
        <Text accessibilityRole="header" style={[type.title, { color: colors.ink, flex: 1 }]}>
          {row.title}
        </Text>
        <Text style={[type.small, styles.numbers, { color: colors.ink2 }]}>
          {formatCount(row.count)} {row.count === 1 ? "file" : "files"}
        </Text>
      </SectionBar>
    ),
    [colors],
  );
  // The list redraws its rows when this changes, so it lists everything a row draws besides its own data.
  const renderRow = useCallback(
    ({ item: row }: { item: GridRow }) =>
      row.type === "month" ? (
        renderMonth(row)
      ) : (
        <TileRow>
          {row.tiles.map(({ tile, index }, column) => {
            const first = tile.post.items[0]!;
            const file = view!.source.get(fileIdOf(tile.account, first.path))!;
            return (
              <Tile
                key={column}
                tile={tile}
                file={file}
                index={index}
                size={size}
                skin={skin}
                favorite={favorites.has(tile.post.key)}
                selecting={selecting}
                selected={selecting && tileIds(tile).every((id) => selected.has(id))}
                holding={holding === index}
                onPress={onPressTile}
                onPressIn={selecting ? undefined : prepareTile}
              />
            );
          })}
        </TileRow>
      ),
    [view, size, skin, favorites, selecting, selected, holding, renderMonth, onPressTile, prepareTile],
  );

  const closeViewer = useCallback(() => setOpen(null), []);
  // A share goes to the Download tab, which the viewer would cover.
  const shared = useShare();
  useEffect(() => {
    if (shared !== null) setOpen(null);
  }, [shared]);

  /** The viewer moves on to the file after the one deleted, or closes when none are left. */
  function afterViewerDelete(index: number, ids: Set<string>) {
    setOpen((current) => {
      if (!current) return null;
      const sections = pruneSections(current.view.sections, ids);
      const files = viewerFiles(sections);
      if (files.length === 0) return null;
      return {
        ...current,
        view: { ...current.view, sections, files },
        index: Math.min(index, files.length - 1),
        generation: current.generation + 1,
      };
    });
  }

  // Only while selecting: each is a pass over the whole album.
  const chosen: OfflineIndexFile[] = view && selecting ? view.files.filter((file) => selected.has(file.id)).map((file) => view.source.get(file.id)!) : [];
  const chosenTiles = selecting ? tiles.filter((tile) => tileIds(tile).every((id) => selected.has(id))) : [];
  const none = chosen.length === 0;
  const lacking = [
    actions.blocked.favorite ? { action: "Favorite", permission: PHONE_PERMISSION_LABEL.canFavorite } : null,
    actions.blocked.remove ? { action: "Delete", permission: PHONE_PERMISSION_LABEL.canManageFiles } : null,
  ].flatMap((item) => item ?? []);
  const barNote = actions.blocked.transfer
    ? "These need your PC, and it can't be reached."
    : lacking.length > 0
      ? `For ${lacking.map((item) => item.action).join(" and ")}, turn on ${lacking.map((item) => `"${item.permission}"`).join(" and ")} for this phone on the PC.`
      : chosen.length > 1
        ? "Share sends one file at a time."
        : null;
  const account = listing?.accounts.find((item) => item.folder === name);
  const subtitle = [
    account?.site && account.site !== "url" ? siteDef(account.site).label : null,
    `${formatCount(total.files)} ${total.files === 1 ? "file" : "files"}`,
    formatBytes(total.bytes),
    paused.data ? "Automatic updates paused" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  /** Why Update can't be used now, or null when it can. */
  const updateBlocked = pc.away ? "Can't reach your PC." : access.canDownload ? null : needs("canDownload");
  async function update() {
    if (updateBlocked) {
      actions.say(updateBlocked, true);
      return;
    }
    await pc.perform(
      "update",
      (session) => act(session, { action: "account.update", account: name }),
      () => "Queued an update. Follow it in History.",
    );
    void reloadRuns();
  }

  async function setPaused(value: boolean) {
    await pc.perform(
      "pause",
      (session) => act(session, { action: "account.pause", account: name, paused: value }),
      () => (value ? "Automatic updates skip this account now." : "Automatic updates include this account again."),
    );
    void paused.reload();
  }

  async function rename(to: string) {
    const done = await pc.perform("rename", (session) => act(session, { action: "account.rename", account: name, to }));
    if (!done?.folder) return;
    await changed();
    router.setParams({ name: done.folder });
  }

  // The PC's header and toolbar. It scrolls away with the title, as the month titles need the room.
  const albumHeader = (
    <View style={{ paddingTop: top }}>
      <LargeTitle title={name} subtitle={subtitle} />
      {total.files > 0 ? (
        // Pinching the grid picks how many go across.
        <View style={styles.toolbar} onLayout={measure("row")}>
          {/* Measured in words only, so the width they need is still known while icons stand in for them. */}
          <View onLayout={filterIcons ? undefined : measure("words")}>
            <Segmented<GalleryFilter> label="Show" value={filter} options={filterIcons ? FILTER_SHAPES : FILTER_WORDS} onChange={setFilter} dense={filterIcons} />
          </View>
          <View onLayout={measure("sort")}>
            <Segmented<GallerySort> label="Sort by" value={sort} options={SORT_ICONS} onChange={setSort} dense />
          </View>
        </View>
      ) : null}
    </View>
  );

  return (
    <View style={{ flex: 1 }}>
      <Screen
        header={
          selecting ? (
            <SelectHeader
              title={chosenTiles.length === 0 ? "Select items" : `${formatCount(chosenTiles.length)} selected`}
              onCancel={stopSelecting}
              onSelectAll={() => setSelected(new Set(view?.files.map((file) => file.id)))}
            />
          ) : (
            <Header back={{ label: "Library", onPress: () => (router.canGoBack() ? router.back() : router.replace("/")) }} middle={month.pill}>
              {/* The glass toolbar has the month in its middle, so it has room for the icon only. */}
              <TextButton
                label={glass ? undefined : updateLabel}
                accessibilityLabel={updateLabel}
                icon={glass ? <RefreshIcon color={colors.accent} /> : undefined}
                off={updateBlocked !== null}
                disabled={pc.busy !== null || running !== undefined}
                onPress={() => void update()}
              />
              <TextButton label="Select" disabled={tiles.length === 0} onPress={() => setSelecting(true)} />
              <TextButton menu accessibilityLabel="Account options" icon={<MoreIcon color={colors.accent} />} onPress={() => setMenu(true)} />
            </Header>
          )
        }
        floating={
          <>
            {selecting ? (
              <SelectionBar note={barNote} onLayout={(event) => setBarHeight(event.nativeEvent.layout.height)}>
                <ActionBar
                  onBlocked={(why) => actions.say(why, true)}
                  actions={[
                    {
                      label: "Save to phone",
                      icon: (color) => <SaveIcon color={color} />,
                      disabled: none || actions.busy,
                      blocked: actions.blocked.transfer,
                      onPress: () => {
                        void actions.save(chosen);
                        stopSelecting();
                      },
                    },
                    {
                      label: "Share",
                      icon: (color) => <ShareIcon color={color} />,
                      disabled: none || actions.busy,
                      blocked: actions.blocked.transfer ?? (chosen.length > 1 ? "Share sends one file at a time. Choose just one." : null),
                      onPress: () => {
                        void actions.share(chosen[0]!);
                        stopSelecting();
                      },
                    },
                    {
                      label: "Favorite",
                      icon: (color) => <StarIcon color={color} />,
                      disabled: chosenTiles.length === 0,
                      blocked: actions.blocked.favorite,
                      onPress: () => {
                        void actions.favorite(
                          name,
                          [...new Set(chosenTiles.map((tile) => tile.post.key))],
                          true,
                        );
                        stopSelecting();
                      },
                    },
                    {
                      label: "Delete",
                      icon: (color) => <TrashIcon color={color} />,
                      danger: true,
                      disabled: none || actions.busy,
                      blocked: actions.blocked.remove,
                      onPress: () => actions.remove(name, chosen, stopSelecting),
                    },
                  ]}
                />
              </SelectionBar>
            ) : null}
            <ProblemNotice message={actions.message ?? pc.message} above={selecting ? barHeight : undefined} />
          </>
        }
      >
        <GestureDetector gesture={gesture}>
          <View {...grid.containerProps} style={styles.grid}>
            <Animated.View style={[styles.fill, grid.pinchStyle]}>
              <FlashList
                key={grid.listKey}
                ref={grid.list}
                onLoad={grid.onListLoad}
                {...grid.startAt}
                data={grid.rows}
                scrollEnabled={!select.dragging && !grid.pinching}
                keyExtractor={rowKey}
                getItemType={rowType}
                // Liquid Glass names the month in the toolbar instead; a pinned title would lie across the photos.
                stickyHeaderIndices={glass ? undefined : grid.sticky}
                drawDistance={settled ? size * 3 : 0}
                maintainVisibleContentPosition={KEEPS_NO_PLACE}
                onScroll={onScroll}
                scrollEventThrottle={16}
                contentContainerStyle={{ paddingBottom: NOTICE_SPACE + (selecting ? barHeight : tabSpace) }}
                refreshControl={pullToRefresh}
                ListHeaderComponent={<View onLayout={grid.onHeaderLayout}>{albumHeader}</View>}
                ListEmptyComponent={
                  <Text style={[type.body, styles.empty, { color: colors.ink2 }]}>
                    {total.files === 0 ? "No files here yet." : "Nothing matches this filter. Choose All to see every file."}
                  </Text>
                }
                renderItem={renderRow}
              />
            </Animated.View>
            {grid.morph ? (
              <GridMorph morph={grid.morph} renderMonth={renderMonth} header={albumHeader} />
            ) : grid.reflow ? (
              <GridReflow
                // A reflow that replaces one still moving starts from the beginning, not from where that one had got to.
                key={grid.reflow.id}
                reflow={grid.reflow}
                renderMonth={renderMonth}
                onDone={grid.endReflow}
              />
            ) : null}
          </View>
        </GestureDetector>
      </Screen>
      <AccountMenu
        open={menu}
        onClose={() => setMenu(false)}
        access={access}
        away={pc.away}
        busy={pc.busy !== null}
        paused={paused.data ?? null}
        onPause={(value) => void setPaused(value)}
        onRename={() => setRenaming(true)}
      />
      <PromptSheet
        open={renaming}
        onClose={() => setRenaming(false)}
        title="Rename folder"
        label="Folder name on the PC"
        initial={name}
        action="Rename"
        hint="Favorites and download history move with it."
        onSubmit={(to) => void rename(to)}
      />
      {open ? (
        <Portal>
          <Viewer
            key={`${open.visit}.${open.generation}`}
            view={open.view}
            startIndex={open.index}
            actions={actions}
            hero={grid.hero}
            entrance={open.generation === 0}
            onClose={closeViewer}
            onDeleted={afterViewerDelete}
          />
        </Portal>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grid: { flex: 1, overflow: "hidden" },
  empty: { padding: space.screen },
  month: { flexDirection: "row", alignItems: "center", paddingHorizontal: space.screen, height: MONTH_HEIGHT },
  toolbar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginHorizontal: space.screen,
    marginBottom: space.medium,
    gap: space.small,
  },
  numbers: { fontVariant: ["tabular-nums"] },
});

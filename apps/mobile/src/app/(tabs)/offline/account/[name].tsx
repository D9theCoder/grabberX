import { FlashList } from "@shopify/flash-list";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import { tileIds } from "@grabberx/shared/gallery/sections";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import { GALLERY_FILTERS } from "@grabberx/shared/lib/gallery";
import type { GalleryFilter, GallerySort, StoryView } from "@grabberx/shared/lib/gallery";
import { offlineRelPath } from "@grabberx/shared/lib/offline";
import { accountView, albumStories, fileOfTile } from "../../../../core/library";
import type { GridRow } from "../../../../core/library";
import { counted } from "../../../../core/look";
import { GridCell, GridMorph, GridReflow, GridRows } from "../../../../gallery/grid-morph";
import { GridTools, useGridFilter } from "../../../../gallery/grid-tools";
import { HoldPreview } from "../../../../gallery/hold-preview";
import { useMonthPill } from "../../../../gallery/month-pill";
import { useAlbumFlight } from "../../../../gallery/use-album-flight";
import { MONTH_HEIGHT, Tile, TileRow, useTileSkin } from "../../../../gallery/tile";
import { keepAction } from "../../../../gallery/keep-sheet";
import { useFileActions } from "../../../../gallery/use-file-actions";
import { KEEPS_NO_PLACE, useGrid } from "../../../../gallery/use-grid";
import { useOpenViewer } from "../../../../gallery/use-open-viewer";
import { usePrepareTile } from "../../../../gallery/use-prepare-tile";
import { useTileSelection } from "../../../../gallery/use-tile-selection";
import { Viewer } from "../../../../gallery/viewer";
import { useLibrary } from "../../../../state/library-context";
import { useSaved } from "../../../../state/use-saved";
import type { StackNavigation } from "../../../../ui/apple-stack";
import { ActionBar, NOTICE_SPACE, ProblemNotice, SelectionBar } from "../../../../ui/bars";
import { TextButton } from "../../../../ui/controls";
import { Header, LargeTitle, SelectHeader } from "../../../../ui/header";
import { SaveIcon, ShareIcon } from "../../../../ui/icons";
import { useLook } from "../../../../ui/look";
import { Portal } from "../../../../ui/portal";
import { Screen, usePullRefresh, useTopSpace } from "../../../../ui/screen";
import { SectionBar } from "../../../../ui/section-bar";
import { useTabScroll, useTabSpace } from "../../../../ui/tab-space";
import { Text } from "../../../../ui/text";
import { space, type, useColors } from "../../../../ui/theme";

type MonthRow = Extract<GridRow, { type: "month" }>;

const rowKey = (row: GridRow) => row.key;
const rowType = (row: GridRow) => row.type;

/** Saved media on this phone for one account, opened from the Offline tab's account grid. */
export default function OfflineAccountScreen() {
  const { name } = useLocalSearchParams<{ name: string }>();
  const { prefs, setColumns, refresh, keptBy, pinFiles } = useLibrary();
  const saved = useSaved(true);
  const colors = useColors();
  const { glass } = useLook();
  const skin = useTileSkin();
  const { width } = useWindowDimensions();
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const tabScrolled = useTabScroll();
  const actions = useFileActions();
  const [filter, setFilter] = useState<GalleryFilter>("all");
  const [storyView, setStoryView] = useState<StoryView | null>(null);
  const [sort, setSort] = useState<GallerySort>("newest");
  const viewer = useOpenViewer();

  const grouped = prefs.groupPosts;
  const stories = albumStories(saved?.listing ?? null, name, storyView);
  const account = useMemo(() => saved?.listing.accounts.find((entry) => entry.folder === name) ?? null, [saved, name]);
  const singles = account?.websites;
  const view = useMemo(
    () => (saved ? accountView(saved.listing, name, { filter, stories: stories.view, sort, grouped }) : null),
    [saved, name, filter, stories.view, sort, grouped],
  );
  const favorites = useMemo(() => new Set(account?.favorites), [account]);

  const grid = useGrid({ view, columns: prefs.columns, width, topInset: top, bottomInset: tabSpace, onColumns: setColumns, mode: prefs.pinchMode });
  const { size, onScroll: gridScrolled } = grid;
  const month = useMonthPill(grid, top, true);
  const selection = useTileSelection({ view, grid, topInset: top, bottomInset: tabSpace });
  const { selecting, selected, holding, tiles, barHeight, stop: stopSelecting } = selection;
  const tools = { stories: stories.offered ? { view: stories.view, onView: setStoryView } : undefined, filters: GALLERY_FILTERS, filter: filter, onFilter: setFilter, sort: sort, onSort: setSort };
  const floatingFilter = useGridFilter<GalleryFilter>(grid, top, tools, selecting);
  const { follow: followMonth } = month;
  const { follow: followFilter } = floatingFilter;
  const follow = useCallback(() => {
    followMonth();
    followFilter();
  }, [followMonth, followFilter]);
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      tabScrolled(event, gridScrolled(event));
      follow();
    },
    [gridScrolled, tabScrolled, follow],
  );

  const pullToRefresh = usePullRefresh(refresh, !selecting);
  const navigation = useNavigation<StackNavigation>();
  useAlbumFlight(name, view, grid, navigation, top, prefs.albumTransition === "flight", "offline");

  const press = useRef<(index: number) => void>(() => {});
  press.current = (index) => {
    if (!view || selection.justMoved()) return;
    if (selecting) {
      const tile = tiles[index];
      if (tile) selection.toggle(tileIds(tile));
      return;
    }
    viewer.show(view, index);
  };
  const onPressTile = useCallback((index: number) => press.current(index), []);
  const prepareTile = usePrepareTile(view);

  const renderMonth = useCallback(
    (row: MonthRow) => (
      <SectionBar style={styles.month}>
        <Text accessibilityRole="header" numberOfLines={1} style={singles ? [type.title, styles.website, { color: colors.ink }] : [type.label, { color: colors.ink2 }]}>
          {row.title}
        </Text>
        {singles ? <Text style={[type.small, styles.numbers, { color: colors.ink2 }]}>{counted(row.count, "file")}</Text> : null}
      </SectionBar>
    ),
    [colors, singles],
  );

  const renderRow = useCallback(
    ({ item: row }: { item: GridRow }) =>
      row.type === "month" ? (
        renderMonth(row)
      ) : (
        <TileRow>
          {row.tiles.map(({ tile, index }, column) => {
            const file = fileOfTile(view!, tile)!;
            return (
              <Tile
                key={column}
                tile={tile}
                file={file}
                index={index}
                size={size}
                skin={skin}
                favorite={favorites.has(tile.post.key)}
                website={singles?.[offlineRelPath(file.folder, file.filename)]}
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
    [view, size, skin, favorites, singles, selecting, selected, holding, renderMonth, onPressTile, prepareTile],
  );

  const chosen = selection.chosen();
  const chosenTiles = selection.chosenTiles();
  const none = chosen.length === 0;
  const blocked = actions.blockedFor(chosen);
  const barNote = blocked.transfer
    ? "These need your PC, and it can't be reached."
    : chosen.length > 1
      ? "Share sends one file at a time."
      : null;

  const totalFiles = account ? account.imageCount + account.videoCount : 0;
  const subtitle = account ? `${counted(totalFiles, "file")} · ${formatBytes(account.totalBytes)} on this phone` : null;

  const header = (
    <View style={{ paddingTop: top }}>
      <LargeTitle title={name} subtitle={subtitle} />
      {totalFiles > 0 ? (
        <GridTools<GalleryFilter> {...tools} />
      ) : null}
    </View>
  );

  const back = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/offline");
  }, []);

  const nothing = (
    <View style={styles.empty}>
      <Text style={[type.body, { color: colors.ink2 }]}>
        {totalFiles === 0
          ? "No saved files left in this account."
          : filter === "favorites"
            ? "No saved favorites in this account."
            : `No saved ${filter === "all" ? stories.view : filter} in this account.`}
      </Text>
    </View>
  );

  return (
    <View style={styles.fill}>
      <Screen
        header={
          selecting ? (
            <SelectHeader
              title={chosenTiles.length === 0 ? "Select items" : `${formatCount(chosenTiles.length)} selected`}
              onCancel={stopSelecting}
              onSelectAll={selection.selectAll}
            />
          ) : (
            <Header back={{ label: "Offline", onPress: back }} middle={month.pill} quiet>
              <TextButton label="Select" disabled={tiles.length === 0} onPress={selection.start} />
            </Header>
          )
        }
        floating={
          <>
            {selecting ? (
              <SelectionBar note={barNote} onLayout={selection.onBarLayout}>
                <ActionBar
                  onBlocked={(why) => actions.say(why, true)}
                  actions={[
                    {
                      label: "Save to phone",
                      short: "Save",
                      icon: (color) => <SaveIcon color={color} />,
                      disabled: none || actions.busy,
                      blocked: blocked.transfer,
                      onPress: () => {
                        void actions.save(chosen);
                        stopSelecting();
                      },
                    },
                    keepAction({ chosen, pinned: prefs.keep.pinned, keptBy, pinFiles, say: actions.say, done: stopSelecting }),
                    {
                      label: "Share",
                      icon: (color) => <ShareIcon color={color} />,
                      disabled: none || actions.busy,
                      blocked: blocked.transfer ?? (chosen.length > 1 ? "Share sends one file at a time. Choose just one." : null),
                      onPress: () => {
                        void actions.share(chosen[0]!);
                        stopSelecting();
                      },
                    },
                  ]}
                />
              </SelectionBar>
            ) : null}
            {floatingFilter.button}
            <ProblemNotice message={actions.message} above={selecting ? barHeight : undefined} />
          </>
        }
      >
        <GestureDetector gesture={selection.gesture}>
          <View {...grid.containerProps} style={styles.grid}>
            <Animated.View style={[styles.fill, grid.pinchStyle]}>
              <GridRows moving={grid.reflow !== null}>
                <FlashList
                  key={grid.listKey}
                  ref={grid.list}
                  onLoad={grid.onListLoad}
                  {...grid.startAt}
                  data={grid.rows}
                  scrollEnabled={!selection.dragging && !grid.pinching}
                  CellRendererComponent={GridCell}
                  keyExtractor={rowKey}
                  getItemType={rowType}
                  stickyHeaderIndices={glass ? undefined : grid.sticky}
                  drawDistance={size * 3}
                  maintainVisibleContentPosition={KEEPS_NO_PLACE}
                  onScroll={onScroll}
                  scrollEventThrottle={16}
                  contentContainerStyle={{ paddingBottom: NOTICE_SPACE + (selecting ? barHeight : tabSpace) }}
                  refreshControl={pullToRefresh}
                  ListHeaderComponent={<View onLayout={grid.onHeaderLayout}>{header}</View>}
                  ListEmptyComponent={nothing}
                  renderItem={renderRow}
                />
              </GridRows>
            </Animated.View>
            {grid.morph ? (
              <GridMorph morph={grid.morph} renderMonth={renderMonth} header={header} />
            ) : grid.reflow ? (
              <GridReflow key={grid.reflow.id} reflow={grid.reflow} renderMonth={renderMonth} onDone={grid.endReflow} />
            ) : null}
          </View>
        </GestureDetector>
      </Screen>
      {selection.preview ? (
        <Portal>
          <HoldPreview file={selection.preview} />
        </Portal>
      ) : null}
      {viewer.open ? (
        <Portal>
          <Viewer key={viewer.open.visit} view={viewer.open.view} startIndex={viewer.open.index} actions={actions} hero={grid.hero} onClose={viewer.close} />
        </Portal>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grid: { flex: 1, overflow: "hidden" },
  website: { flex: 1 },
  numbers: { fontVariant: ["tabular-nums"] },
  month: { flexDirection: "row", alignItems: "center", paddingHorizontal: space.screen, height: MONTH_HEIGHT },
  empty: { paddingHorizontal: space.screen, paddingTop: space.small },
});

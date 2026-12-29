/** A grid of posts from any accounts, by account or by date: what Favorites and New are. */
import { FlashList } from "@shopify/flash-list";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentProps, ComponentType, ReactNode } from "react";
import { ActivityIndicator, StyleSheet, useWindowDimensions, View } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import { tileIds } from "@grabberx/shared/gallery/sections";
import type { GridTile, ViewerFile } from "@grabberx/shared/gallery/sections";
import { formatCount } from "@grabberx/shared/lib/format";
import { GALLERY_FILTERS } from "@grabberx/shared/lib/gallery";
import type { GallerySort } from "@grabberx/shared/lib/gallery";
import { favoritesView } from "../core/favorites";
import type { Favorites, FavoritesFilter, FavoritesOrder } from "../core/favorites";
import { fileOfTile } from "../core/library";
import type { GridRow } from "../core/library";
import { counted } from "../core/look";
import { rowsAbove } from "../core/selection";
import { useLibrary } from "../state/library-context";
import { ActionBar, NOTICE_SPACE, ProblemNotice, SelectionBar } from "../ui/bars";
import { TextButton } from "../ui/controls";
import { Header, LargeTitle, SelectHeader } from "../ui/header";
import { ChevronIcon, MoreIcon, SaveIcon, ShareIcon } from "../ui/icons";
import type { IconProps } from "../ui/icons";
import { useLook } from "../ui/look";
import { PressScale } from "../ui/motion";
import { afterClosing, Menu, SheetHeading, SheetRow } from "../ui/overlays";
import { Portal } from "../ui/portal";
import { Screen, usePullRefresh, useTopSpace } from "../ui/screen";
import { SectionBar } from "../ui/section-bar";
import { useTabScroll, useTabSpace } from "../ui/tab-space";
import { Text } from "../ui/text";
import { space, TOUCH, type, useColors } from "../ui/theme";
import { FindField } from "./find-field";
import { GridCell, GridMorph, GridReflow, GridRows } from "./grid-morph";
import { GridTools, useGridFilter } from "./grid-tools";
import { HoldPreview } from "./hold-preview";
import { keepAction } from "./keep-sheet";
import { useMonthPill } from "./month-pill";
import { MONTH_HEIGHT, Tile, TileRow, useTileSkin } from "./tile";
import { useFileActions } from "./use-file-actions";
import type { FileActions } from "./use-file-actions";
import { KEEPS_NO_PLACE, useGrid } from "./use-grid";
import { useOpenViewer } from "./use-open-viewer";
import { usePrepareTile } from "./use-prepare-tile";
import { useTileSelection } from "./use-tile-selection";
import { Viewer } from "./viewer";

type SectionRow = Extract<GridRow, { type: "month" }>;
type BarAction = ComponentProps<typeof ActionBar>["actions"][number];

const KINDS = GALLERY_FILTERS.filter((option): option is { value: FavoritesFilter; label: string } => option.value !== "favorites");

const rowKey = (row: GridRow) => row.key;
const rowType = (row: GridRow) => row.type;

export interface CollectionOrder {
  value: FavoritesOrder;
  label: string;
  hint?: string;
  icon: ComponentType<IconProps>;
}

export function CollectionScreen({
  title,
  collection,
  subtitle,
  orders,
  starred,
  empty,
  onOpenAccount,
  noteFor,
  action,
  ownTab,
  back,
  tools: extra,
  onSeen,
}: {
  title: string;
  collection: Favorites | null;
  /** Under the title while nothing narrows the list; how many of them are shown otherwise. */
  subtitle: string;
  orders: readonly CollectionOrder[];
  /** The favorite posts of an account, where a star says something. */
  starred?: (account: string) => ReadonlySet<string> | undefined;
  empty: (by: { filter: FavoritesFilter; query: string; total: number }) => ReactNode;
  /** Makes an account's name open it. */
  onOpenAccount?: (name: string) => void;
  /** What the selection's bar says besides why a transfer can't be done. */
  noteFor?: (blocked: ReturnType<FileActions["blockedFor"]>) => string | null;
  /** The bar's last action, after Save and Share. */
  action?: (chosen: { tiles: GridTile[]; blocked: ReturnType<FileActions["blockedFor"]>; actions: FileActions; done: () => void }) => BarAction;
  /** The title says what the header's connection label would. */
  ownTab?: boolean;
  /** For one that isn't the first screen of its tab. */
  back?: { label: string; onPress: () => void };
  /** Buttons under the title, for what is done with all of it. */
  tools?: (actions: FileActions) => ReactNode;
  /** Posts that were scrolled past, came to the end with, or were opened. A post may be told of again. */
  onSeen?: (tiles: readonly GridTile[]) => void;
}) {
  const { listing, refresh, refreshing, prefs, setColumns, keptBy, pinFiles } = useLibrary();
  const colors = useColors();
  const { glass } = useLook();
  const skin = useTileSkin();
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const tabScrolled = useTabScroll();
  const { width } = useWindowDimensions();
  const actions = useFileActions();
  const [filter, setFilter] = useState<FavoritesFilter>("all");
  const [sort, setSort] = useState<GallerySort>("newest");
  const [order, setOrder] = useState<FavoritesOrder>(orders[0]!.value);
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState(false);
  // The viewer keeps the files it opened with, so taking a star away doesn't pull the picture from under it.
  const viewer = useOpenViewer();
  const grouped = prefs.groupPosts;
  const [now] = useState(Date.now);
  const view = useMemo(
    () => (collection ? favoritesView(collection, { filter, sort, order, query, grouped, now }) : null),
    [collection, filter, sort, order, query, grouped, now],
  );
  const grid = useGrid({ view, columns: prefs.columns, width, topInset: top, bottomInset: tabSpace, onColumns: setColumns, mode: prefs.pinchMode });
  const { size, onScroll: gridScrolled } = grid;
  const section = useMonthPill(grid, top, ownTab);
  const selection = useTileSelection({ view, grid, topInset: top, bottomInset: tabSpace });
  const { selecting, selected, store: selectionStore, tiles, barHeight, stop: stopSelecting } = selection;
  // "Oldest first" says nothing about how alike files are, so it arranges them by date.
  const changeSort = (next: GallerySort) => {
    setSort(next);
    if (order === "alike") setOrder("date");
  };
  const tools = { filters: KINDS, filter: filter, onFilter: setFilter, sort: sort, onSort: changeSort };
  const floatingFilter = useGridFilter<FavoritesFilter>(grid, top, tools, selecting);
  const { follow: followMonth } = section;
  const { follow: followFilter } = floatingFilter;
  const follow = useCallback(() => {
    followMonth();
    followFilter();
  }, [followMonth, followFilter]);
  const { rows, tops, scroll } = grid;
  // How many rows from the top were told of. Another order or filter begins anew.
  const passed = useRef(0);
  useEffect(() => {
    passed.current = 0;
  }, [rows]);
  const seePassed = useCallback(
    ({ contentOffset, contentSize, layoutMeasurement }: NativeScrollEvent) => {
      if (!onSeen || contentOffset.y <= 0) return;
      // The last screenful never leaves the top of the screen.
      const atEnd = contentOffset.y + layoutMeasurement.height >= contentSize.height - 4;
      const until = atEnd ? rows.length : rowsAbove(tops, scroll.current.offset + top - scroll.current.header);
      const seen = rows.slice(passed.current, until).flatMap((row) => (row.type === "tiles" ? row.tiles.map(({ tile }) => tile) : []));
      passed.current = Math.max(passed.current, until);
      if (seen.length > 0) onSeen(seen);
    },
    [onSeen, rows, tops, scroll, top],
  );
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      tabScrolled(event, gridScrolled(event));
      follow();
      seePassed(event.nativeEvent);
    },
    [gridScrolled, tabScrolled, follow, seePassed],
  );
  const pullToRefresh = usePullRefresh(refresh, !selecting);
  const looked = viewer.open?.view;
  const look = useCallback(
    (file: ViewerFile) => {
      const tile = looked?.sections.flatMap((part) => part.tiles)[file.tile];
      if (tile) onSeen?.([tile]);
    },
    [looked, onSeen],
  );

  // Tiles are memoized, so what they call must not change from one render to the next.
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
  const toggle = useRef(selection.toggle);
  toggle.current = selection.toggle;
  const openAccount = useRef(onOpenAccount);
  openAccount.current = onOpenAccount;
  const opens = onOpenAccount !== undefined;

  /** Every section's files, for choosing a whole one. */
  const filesOf = useMemo(() => (selecting && view ? new Map(view.sections.map((part) => [part.id, part.tiles.flatMap(tileIds)])) : null), [selecting, view]);
  const renderSection = useCallback(
    (row: SectionRow) => {
      const name = (
        <Text accessibilityRole="header" numberOfLines={1} style={[type.title, styles.title, { color: colors.ink }]}>
          {row.title}
        </Text>
      );
      const ids = filesOf?.get(row.key);
      const all = ids?.every((id) => selected.has(id));
      return (
        <SectionBar style={styles.section}>
          {!opens || order === "month" || order === "date" || order === "alike" || selecting ? (
            <View style={styles.name}>{name}</View>
          ) : (
            <PressScale accessibilityRole="link" accessibilityLabel={`Open ${row.title}`} to={1} dim={0.5} onPress={() => openAccount.current?.(row.title)} style={styles.name}>
              {name}
              <ChevronIcon color={colors.ink3} size={16} />
            </PressScale>
          )}
          {ids ? (
            <PressScale
              accessibilityRole="button"
              accessibilityLabel={`${all ? "Deselect" : "Select"} all of ${row.title}`}
              to={1}
              dim={0.5}
              onPress={() => toggle.current(ids)}
              style={styles.choose}
            >
              <Text style={[type.label, { color: colors.accent }]}>{all ? "Deselect" : "Select"}</Text>
            </PressScale>
          ) : (
            <Text style={[type.small, styles.numbers, { color: colors.ink2 }]}>{counted(row.posts, "post")}</Text>
          )}
        </SectionBar>
      );
    },
    [colors, opens, order, selecting, selected, filesOf],
  );
  // The list redraws its rows when this changes, so it lists everything a row draws besides its own data.
  const renderRow = useCallback(
    ({ item: row }: { item: GridRow }) =>
      row.type === "month" ? (
        renderSection(row)
      ) : (
        <TileRow>
          {row.tiles.map(({ tile, index }, column) => (
            <Tile
              key={column}
              tile={tile}
              file={fileOfTile(view!, tile)!}
              index={index}
              size={size}
              skin={skin}
              favorite={starred?.(tile.account)?.has(tile.post.key) ?? false}
              selecting={selecting}
              selection={selectionStore}
              onPress={onPressTile}
              onPressIn={selecting ? undefined : prepareTile}
            />
          ))}
        </TileRow>
      ),
    [view, size, skin, starred, selecting, selectionStore, renderSection, onPressTile, prepareTile],
  );

  const chosen = selection.chosen();
  const chosenTiles = selection.chosenTiles();
  const none = chosen.length === 0;
  const blocked = actions.blockedFor(chosen);
  const barNote = blocked.transfer
    ? "These need your PC, and it can't be reached."
    : (noteFor?.(blocked) ?? (chosen.length > 1 ? "Share sends one file at a time." : null));

  const total = collection?.posts ?? 0;
  const narrowed = filter !== "all" || query.trim() !== "";
  const shownSubtitle = !view || total === 0 ? null : narrowed ? `${formatCount(view.posts)} of ${counted(total, "post")}` : subtitle;

  const header = (
    <View style={{ paddingTop: top }}>
      <LargeTitle title={title} subtitle={shownSubtitle} />
      {extra ? <View style={styles.tools}>{extra(actions)}</View> : null}
      {collection && total > 0 ? (
        <>
          {collection.accounts.length > 1 ? <FindField label="Find an account" value={query} onChange={setQuery} /> : null}
          <GridTools<FavoritesFilter> {...tools} />
        </>
      ) : null}
    </View>
  );

  const nothing =
    !listing && refreshing && !ownTab ? (
      <View style={styles.loading}>
        <ActivityIndicator color={colors.accent} />
        <Text style={[type.body, { color: colors.ink2 }]}>Reading your library</Text>
      </View>
    ) : !listing && !ownTab ? null : (
      <View style={styles.empty}>{empty({ filter, query: query.trim(), total })}</View>
    );
  const choose = afterClosing(() => setMenu(false));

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
            <Header back={back} middle={section.pill} quiet={ownTab}>
              <TextButton label="Select" disabled={tiles.length === 0} onPress={selection.start} />
              <TextButton menu accessibilityLabel={`${title} options`} icon={<MoreIcon color={colors.accent} />} onPress={() => setMenu(true)} />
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
                    ...(action ? [action({ tiles: chosenTiles, blocked, actions, done: stopSelecting })] : []),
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
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode="on-drag"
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
              <GridMorph morph={grid.morph} renderMonth={renderSection} header={header} />
            ) : grid.reflow ? (
              <GridReflow key={grid.reflow.id} reflow={grid.reflow} renderMonth={renderSection} onDone={grid.endReflow} />
            ) : null}
          </View>
        </GestureDetector>
      </Screen>
      <Menu open={menu} onClose={() => setMenu(false)}>
        <SheetHeading>Arrange by</SheetHeading>
        {orders.map(({ value, ...row }) => (
          <SheetRow key={value} {...row} checked={order === value} onPress={choose(() => setOrder(value))} />
        ))}
      </Menu>
      {selection.preview ? (
        <Portal>
          <HoldPreview file={selection.preview} />
        </Portal>
      ) : null}
      {viewer.open ? (
        <Portal>
          <Viewer key={viewer.open.visit} view={viewer.open.view} startIndex={viewer.open.index} actions={actions} hero={grid.hero} onClose={viewer.close} onLook={look} />
        </Portal>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grid: { flex: 1, overflow: "hidden" },
  loading: { alignItems: "center", gap: space.medium, paddingTop: 48 },
  tools: { flexDirection: "row", flexWrap: "wrap", gap: space.small, paddingHorizontal: space.screen, paddingBottom: space.medium },
  empty: { paddingHorizontal: space.screen, paddingTop: space.small, gap: space.medium },
  section: { flexDirection: "row", alignItems: "center", gap: space.medium, paddingHorizontal: space.screen, height: MONTH_HEIGHT },
  name: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.tight, minHeight: TOUCH },
  title: { flexShrink: 1 },
  choose: { minHeight: TOUCH, justifyContent: "center" },
  numbers: { fontVariant: ["tabular-nums"] },
});

import { FlashList } from "@shopify/flash-list";
import { router } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, useWindowDimensions, View } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import { tileIds } from "@grabberx/shared/gallery/sections";
import { formatCount } from "@grabberx/shared/lib/format";
import type { GallerySort } from "@grabberx/shared/lib/gallery";
import { PHONE_PERMISSION_LABEL } from "@grabberx/shared/lib/mobile-actions";
import { favoritesOf, favoritesView, postKeysByAccount } from "../../core/favorites";
import type { FavoritesFilter, FavoritesOrder } from "../../core/favorites";
import { fileOfTile, FILTERS } from "../../core/library";
import type { GridRow } from "../../core/library";
import { counted } from "../../core/look";
import { FindField } from "../../gallery/find-field";
import { GridMorph, GridReflow } from "../../gallery/grid-morph";
import { GridTools } from "../../gallery/grid-tools";
import { HoldPreview } from "../../gallery/hold-preview";
import { useMonthPill } from "../../gallery/month-pill";
import { MONTH_HEIGHT, Tile, TileRow, useTileSkin } from "../../gallery/tile";
import { useFileActions } from "../../gallery/use-file-actions";
import { useOpenViewer } from "../../gallery/use-open-viewer";
import { KEEPS_NO_PLACE, useGrid } from "../../gallery/use-grid";
import { usePrepareTile } from "../../gallery/use-prepare-tile";
import { useTileSelection } from "../../gallery/use-tile-selection";
import { Viewer } from "../../gallery/viewer";
import { useLibrary } from "../../state/library-context";
import { ActionBar, NOTICE_SPACE, ProblemNotice, SelectionBar } from "../../ui/bars";
import { TextButton } from "../../ui/controls";
import { Header, LargeTitle, SelectHeader } from "../../ui/header";
import { ChevronIcon, MoreIcon, SaveIcon, ShareIcon, UnstarIcon } from "../../ui/icons";
import { useLook } from "../../ui/look";
import { ByNameIcon, CalendarIcon, FavoriteIcon } from "../../ui/menu-icons";
import { PressScale } from "../../ui/motion";
import { afterClosing, Menu, SheetHeading, SheetRow } from "../../ui/overlays";
import { Portal } from "../../ui/portal";
import { Screen, usePullRefresh, useTopSpace } from "../../ui/screen";
import { SectionBar } from "../../ui/section-bar";
import { useTabScroll, useTabSpace } from "../../ui/tab-space";
import { Text } from "../../ui/text";
import { space, TOUCH, type, useColors } from "../../ui/theme";

type SectionRow = Extract<GridRow, { type: "month" }>;

const KINDS = FILTERS.filter((option): option is { value: FavoritesFilter; label: string } => option.value !== "favorites");
const ORDERS = [
  { value: "name", label: "Account name", icon: ByNameIcon },
  { value: "count", label: "Most favorites", icon: FavoriteIcon },
  { value: "month", label: "Month", hint: "All accounts together", icon: CalendarIcon },
] as const;

const rowKey = (row: GridRow) => row.key;
const rowType = (row: GridRow) => row.type;

export default function FavoritesScreen() {
  const { listing, refresh, refreshing, problem, prefs, setColumns, access } = useLibrary();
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
  const [order, setOrder] = useState<FavoritesOrder>("name");
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState(false);
  // The viewer keeps the files it opened with, so taking a star away doesn't pull the picture from under it.
  const viewer = useOpenViewer();
  const grouped = prefs.groupPosts;
  const favorites = useMemo(() => (listing ? favoritesOf(listing) : null), [listing]);
  const view = useMemo(
    () => (favorites ? favoritesView(favorites, { filter, sort, order, query, grouped }) : null),
    [favorites, filter, sort, order, query, grouped],
  );
  const grid = useGrid({ view, columns: prefs.columns, width, topInset: top, bottomInset: tabSpace, onColumns: setColumns, mode: prefs.pinchMode });
  const { size, onScroll: gridScrolled } = grid;
  const section = useMonthPill(grid, top);
  const { follow } = section;
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      tabScrolled(event, gridScrolled(event));
      follow();
    },
    [gridScrolled, tabScrolled, follow],
  );
  const selection = useTileSelection({ view, grid, topInset: top, bottomInset: tabSpace });
  const { selecting, selected, holding, tiles, barHeight, stop: stopSelecting } = selection;
  const pullToRefresh = usePullRefresh(refresh, !selecting);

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
          {order === "month" || selecting ? (
            <View style={styles.name}>{name}</View>
          ) : (
            <PressScale
              accessibilityRole="link"
              accessibilityLabel={`Open ${row.title}`}
              to={1}
              dim={0.5}
              onPress={() => router.push({ pathname: "/account/[name]", params: { name: row.title } }, { withAnchor: true })}
              style={styles.name}
            >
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
    [colors, order, selecting, selected, filesOf],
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
              // All of them are, so a star on each would say nothing.
              favorite={false}
              selecting={selecting}
              selected={selecting && tileIds(tile).every((id) => selected.has(id))}
              holding={holding === index}
              onPress={onPressTile}
              onPressIn={selecting ? undefined : prepareTile}
            />
          ))}
        </TileRow>
      ),
    [view, size, skin, selecting, selected, holding, renderSection, onPressTile, prepareTile],
  );

  const chosen = selection.chosen();
  const chosenTiles = selection.chosenTiles();
  const none = chosen.length === 0;
  const blocked = actions.blockedFor(chosen);
  const away = problem?.kind === "unreachable";
  const barNote = blocked.transfer
    ? "These need your PC, and it can't be reached."
    : blocked.favorite && !away
      ? `To remove favorites, turn on "${PHONE_PERMISSION_LABEL.canFavorite}" for this phone on the PC.`
      : chosen.length > 1
        ? "Share sends one file at a time."
        : null;

  const total = favorites?.posts ?? 0;
  const narrowed = filter !== "all" || query.trim() !== "";
  const subtitle =
    !favorites || !view || total === 0
      ? null
      : narrowed
        ? `${formatCount(view.posts)} of ${counted(total, "post")}`
        : `${counted(total, "post")} from ${counted(favorites.accounts.length, "account")}`;

  const header = (
    <View style={{ paddingTop: top }}>
      <LargeTitle title="Favorites" subtitle={subtitle} />
      {favorites && total > 0 ? (
        <>
          {favorites.accounts.length > 1 ? <FindField label="Find an account" value={query} onChange={setQuery} /> : null}
          <GridTools<FavoritesFilter> filters={KINDS} filter={filter} onFilter={setFilter} sort={sort} onSort={setSort} />
        </>
      ) : null}
    </View>
  );

  const nothing =
    !listing && refreshing ? (
      <View style={styles.loading}>
        <ActivityIndicator color={colors.accent} />
        <Text style={[type.body, { color: colors.ink2 }]}>Reading your library</Text>
      </View>
    ) : !listing ? null : (
      <View style={styles.empty}>
        <Text style={[type.body, { color: colors.ink2 }]}>
          {total === 0
            ? "No favorites yet. Press the star on a photo or video to keep it here."
            : query.trim() === ""
              ? `No ${filter === "videos" ? "videos" : "photos"} in your favorites.`
              : filter === "all"
                ? "No account with favorites has that name."
                : `No favorite ${filter} from an account with that name.`}
        </Text>
        {total === 0 && !access.canFavorite && !away ? (
          <Text style={[type.body, { color: colors.ink2 }]}>
            This phone can&apos;t add them yet. On the PC, open Settings, then Phones, and turn on &quot;{PHONE_PERMISSION_LABEL.canFavorite}&quot;.
          </Text>
        ) : null}
      </View>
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
            <Header middle={section.pill}>
              <TextButton label="Select" disabled={tiles.length === 0} onPress={selection.start} />
              <TextButton menu accessibilityLabel="Favorites options" icon={<MoreIcon color={colors.accent} />} onPress={() => setMenu(true)} />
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
                      icon: (color) => <SaveIcon color={color} />,
                      disabled: none || actions.busy,
                      blocked: blocked.transfer,
                      onPress: () => {
                        void actions.save(chosen);
                        stopSelecting();
                      },
                    },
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
                    {
                      label: "Unfavorite",
                      icon: (color) => <UnstarIcon color={color} />,
                      disabled: chosenTiles.length === 0,
                      blocked: blocked.favorite,
                      onPress: () => {
                        void actions.unfavorite(postKeysByAccount(chosenTiles));
                        stopSelecting();
                      },
                    },
                  ]}
                />
              </SelectionBar>
            ) : null}
            <ProblemNotice message={actions.message} above={selecting ? barHeight : undefined} />
          </>
        }
      >
        <GestureDetector gesture={selection.gesture}>
          <View {...grid.containerProps} style={styles.grid}>
            <Animated.View style={[styles.fill, grid.pinchStyle]}>
              <FlashList
                key={grid.listKey}
                ref={grid.list}
                onLoad={grid.onListLoad}
                {...grid.startAt}
                data={grid.rows}
                scrollEnabled={!selection.dragging && !grid.pinching}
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
        {ORDERS.map(({ value, ...row }) => (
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
          <Viewer key={viewer.open.visit} view={viewer.open.view} startIndex={viewer.open.index} actions={actions} hero={grid.hero} onClose={viewer.close} />
        </Portal>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grid: { flex: 1, overflow: "hidden" },
  loading: { alignItems: "center", gap: space.medium, paddingTop: 48 },
  empty: { paddingHorizontal: space.screen, paddingTop: space.small, gap: space.medium },
  section: { flexDirection: "row", alignItems: "center", gap: space.medium, paddingHorizontal: space.screen, height: MONTH_HEIGHT },
  name: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.tight, minHeight: TOUCH },
  title: { flexShrink: 1 },
  choose: { minHeight: TOUCH, justifyContent: "center" },
  numbers: { fontVariant: ["tabular-nums"] },
});

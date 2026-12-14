import { FlashList } from "@shopify/flash-list";
import { router } from "expo-router";
import { useCallback, useMemo, useRef } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { favoritesView, fileOfTile } from "../../core/library";
import { counted } from "../../core/look";
import type { GridRow } from "../../core/library";
import { MONTH_HEIGHT, Tile, TileRow, useTileSkin } from "../../gallery/tile";
import { useFileActions } from "../../gallery/use-file-actions";
import { useOpenViewer } from "../../gallery/use-open-viewer";
import { KEEPS_NO_PLACE, useGrid } from "../../gallery/use-grid";
import { usePrepareTile } from "../../gallery/use-prepare-tile";
import { Viewer } from "../../gallery/viewer";
import { useLibrary } from "../../state/library-context";
import { Header, LargeTitle } from "../../ui/header";
import { PressScale } from "../../ui/motion";
import { Portal } from "../../ui/portal";
import { NOTICE_SPACE, ProblemNotice } from "../../ui/bars";
import { Screen, usePullRefresh, useTopSpace } from "../../ui/screen";
import { useTabScroll, useTabSpace } from "../../ui/tab-space";
import { Text } from "../../ui/text";
import { space, TOUCH, type, useColors } from "../../ui/theme";

const COLUMNS = 3;

const rowKey = (row: GridRow) => row.key;
const rowType = (row: GridRow) => row.type;

export default function FavoritesScreen() {
  const { listing, refresh, prefs } = useLibrary();
  const colors = useColors();
  const skin = useTileSkin();
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const tabScrolled = useTabScroll();
  const { width } = useWindowDimensions();
  const actions = useFileActions();
  const pullToRefresh = usePullRefresh(refresh);
  // The viewer keeps the files it opened with, so taking a star away doesn't pull the picture from under it.
  const viewer = useOpenViewer();
  const grouped = prefs.groupPosts;
  const view = useMemo(() => (listing ? favoritesView(listing, grouped) : null), [listing, grouped]);
  const grid = useGrid({ view, columns: COLUMNS, width, topInset: top, bottomInset: tabSpace });
  const { size, onScroll: gridScrolled } = grid;
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      gridScrolled(event);
      tabScrolled(event);
    },
    [gridScrolled, tabScrolled],
  );
  const press = useRef<(index: number) => void>(() => {});
  press.current = (index) => {
    if (view) viewer.show(view, index);
  };
  const onPressTile = useCallback((index: number) => press.current(index), []);
  const prepareTile = usePrepareTile(view);

  const renderRow = useCallback(
    ({ item: row }: { item: GridRow }) =>
      row.type === "month" ? (
        <View style={styles.account}>
          <PressScale
            accessibilityRole="link"
            accessibilityLabel={`Open ${row.title}`}
            to={1}
            dim={0.5}
            onPress={() => router.push({ pathname: "/account/[name]", params: { name: row.title } }, { withAnchor: true })}
            style={styles.name}
          >
            <Text numberOfLines={1} style={[type.title, { color: colors.ink }]}>
              {row.title}
            </Text>
          </PressScale>
          <Text style={[type.small, styles.numbers, { color: colors.ink2 }]}>
            {counted(row.posts, "post")}
          </Text>
        </View>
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
              favorite
              onPress={onPressTile}
              onPressIn={prepareTile}
            />
          ))}
        </TileRow>
      ),
    [view, size, skin, colors, onPressTile, prepareTile],
  );

  return (
    <View style={{ flex: 1 }}>
      <Screen header={<Header />} floating={<ProblemNotice message={actions.message} />}>
        <View {...grid.containerProps} style={styles.fill}>
        <FlashList
          onScroll={onScroll}
          scrollEventThrottle={16}
          ref={grid.list}
          data={grid.rows}
          keyExtractor={rowKey}
          getItemType={rowType}
          drawDistance={size * 3}
          maintainVisibleContentPosition={KEEPS_NO_PLACE}
          contentContainerStyle={{ paddingBottom: tabSpace + NOTICE_SPACE }}
          refreshControl={pullToRefresh}
          ListHeaderComponent={
            <View style={{ paddingTop: top }} onLayout={grid.onHeaderLayout}>
              <LargeTitle title="Favorites" subtitle="The same list as on the PC" />
            </View>
          }
          ListEmptyComponent={
            listing ? (
              <Text style={[type.body, styles.empty, { color: colors.ink2 }]}>
                No favorites yet. Press the star on a photo or video to keep it here.
              </Text>
            ) : null
          }
          renderItem={renderRow}
        />
        </View>
      </Screen>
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
  empty: { paddingHorizontal: space.screen },
  account: { flexDirection: "row", alignItems: "center", gap: space.medium, paddingHorizontal: space.screen, height: MONTH_HEIGHT },
  name: { flex: 1, minHeight: TOUCH, justifyContent: "center" },
  numbers: { fontVariant: ["tabular-nums"] },
});

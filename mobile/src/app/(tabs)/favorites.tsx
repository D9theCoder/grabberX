import { FlashList } from "@shopify/flash-list";
import { router } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { RefreshControl, StyleSheet, useWindowDimensions, View } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { fileIdOf } from "@/components/gallery/sections";
import { formatCount } from "@/lib/format";
import { favoritesView } from "../../core/library";
import type { AccountView, GridRow } from "../../core/library";
import { MONTH_HEIGHT, Tile, TileRow, useTileSkin } from "../../gallery/tile";
import { useFileActions } from "../../gallery/use-file-actions";
import { useGrid } from "../../gallery/use-grid";
import { Viewer } from "../../gallery/viewer";
import { useLibrary } from "../../state/library-context";
import { Header, LargeTitle } from "../../ui/header";
import { PressScale } from "../../ui/motion";
import { Portal } from "../../ui/portal";
import { NOTICE_SPACE, ProblemNotice } from "../../ui/problem-notice";
import { Screen, useTopSpace } from "../../ui/screen";
import { useTabScroll, useTabSpace } from "../../ui/tab-space";
import { Text } from "../../ui/text";
import { space, TOUCH, type, useColors } from "../../ui/theme";

const COLUMNS = 3;

const rowKey = (row: GridRow) => row.key;
const rowType = (row: GridRow) => row.type;

export default function FavoritesScreen() {
  const { listing, refresh } = useLibrary();
  const colors = useColors();
  const skin = useTileSkin();
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const tabScrolled = useTabScroll();
  const { width } = useWindowDimensions();
  const actions = useFileActions();
  const [pulled, setPulled] = useState(false);
  // The viewer keeps the files it opened with, so taking a star away doesn't pull the picture from under it.
  const [open, setOpen] = useState<{ view: AccountView; index: number; visit: number } | null>(null);
  // A tile tapped while the last viewer is still leaving gets a viewer of its own.
  const visits = useRef(0);
  const view = useMemo(() => (listing ? favoritesView(listing) : null), [listing]);
  const grid = useGrid({ view, columns: COLUMNS, width, topInset: top, bottomInset: tabSpace });
  const { size, onScroll: gridScrolled } = grid;
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      gridScrolled(event);
      tabScrolled(event);
    },
    [gridScrolled, tabScrolled],
  );
  const closeViewer = useCallback(() => setOpen(null), []);

  const press = useRef<(index: number) => void>(() => {});
  press.current = (index) => {
    const file = view?.files.findIndex((candidate) => candidate.tile === index) ?? -1;
    if (view && file >= 0) setOpen({ view, index: file, visit: ++visits.current });
  };
  const onPressTile = useCallback((index: number) => press.current(index), []);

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
            {formatCount(row.posts)} {row.posts === 1 ? "post" : "posts"}
          </Text>
        </View>
      ) : (
        <TileRow>
          {row.tiles.map(({ tile, index }, column) => (
            <Tile
              key={column}
              tile={tile}
              file={view!.source.get(fileIdOf(tile.account, tile.post.items[0]!.path))!}
              index={index}
              size={size}
              skin={skin}
              favorite
              onPress={onPressTile}
            />
          ))}
        </TileRow>
      ),
    [view, size, skin, colors, onPressTile],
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
          contentContainerStyle={{ paddingBottom: tabSpace + NOTICE_SPACE }}
          refreshControl={
            <RefreshControl
              refreshing={pulled}
              colors={[colors.accent]}
              progressViewOffset={top || undefined}
              onRefresh={() => {
                setPulled(true);
                void refresh().finally(() => setPulled(false));
              }}
            />
          }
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
      {open ? (
        <Portal>
          <Viewer key={open.visit} view={open.view} startIndex={open.index} actions={actions} hero={grid.hero} onClose={closeViewer} />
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

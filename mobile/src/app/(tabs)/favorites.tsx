import { FlashList } from "@shopify/flash-list";
import type { FlashListRef } from "@shopify/flash-list";
import { router } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { Pressable, RefreshControl, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { fileIdOf } from "@/components/gallery/sections";
import { formatCount } from "@/lib/format";
import { favoritesView, gridRows } from "../../core/library";
import type { AccountView, GridRow } from "../../core/library";
import { MONTH_HEIGHT, Tile, TileRow, tileSize } from "../../gallery/tile";
import { useFileActions } from "../../gallery/use-file-actions";
import { Viewer } from "../../gallery/viewer";
import { useLibrary } from "../../state/library-context";
import { Header, LargeTitle } from "../../ui/header";
import { NOTICE_SPACE, ProblemNotice } from "../../ui/problem-notice";
import { Screen, useTopSpace } from "../../ui/screen";
import { useHideTabs, useTabScroll, useTabSpace } from "../../ui/tab-space";
import { space, TOUCH, type, useColors } from "../../ui/theme";

const COLUMNS = 3;

export default function FavoritesScreen() {
  const { listing, refresh, connection } = useLibrary();
  const colors = useColors();
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const onScroll = useTabScroll();
  const { width } = useWindowDimensions();
  const actions = useFileActions();
  const [pulled, setPulled] = useState(false);
  // The viewer keeps the files it opened with, so taking a star away doesn't pull the picture from under it.
  const [open, setOpen] = useState<{ view: AccountView; index: number } | null>(null);
  const list = useRef<FlashListRef<GridRow>>(null);

  const view = useMemo(() => (listing ? favoritesView(listing) : null), [listing]);
  const grid = useMemo(() => gridRows(view?.sections ?? [], COLUMNS), [view]);
  const size = tileSize(width, COLUMNS);
  useHideTabs(open !== null);

  const press = useRef<(index: number) => void>(() => {});
  press.current = (index) => {
    const file = view?.files.findIndex((candidate) => candidate.tile === index) ?? -1;
    if (view && file >= 0) setOpen({ view, index: file });
  };
  const onPressTile = useCallback((index: number) => press.current(index), []);

  return (
    <View style={{ flex: 1 }}>
      <Screen header={<Header />} floating={<ProblemNotice message={actions.message} />}>
        <FlashList
          onScroll={onScroll}
          scrollEventThrottle={16}
          ref={list}
          data={grid.rows}
          keyExtractor={(row) => row.key}
          getItemType={(row) => row.type}
          extraData={connection}
          drawDistance={size * 6}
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
            <View style={{ paddingTop: top }}>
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
          renderItem={({ item: row }) =>
            row.type === "month" ? (
              <View style={styles.account}>
                <Pressable
                  accessibilityRole="link"
                  accessibilityLabel={`Open ${row.title}`}
                  onPress={() => router.push({ pathname: "/account/[name]", params: { name: row.title } }, { withAnchor: true })}
                  style={({ pressed }) => [styles.name, pressed && { opacity: 0.5 }]}
                >
                  <Text numberOfLines={1} style={[type.title, { color: colors.ink }]}>
                    {row.title}
                  </Text>
                </Pressable>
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
                    favorite
                    onPress={onPressTile}
                  />
                ))}
              </TileRow>
            )
          }
        />
      </Screen>
      {open ? <Viewer view={open.view} startIndex={open.index} actions={actions} onClose={() => setOpen(null)} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  empty: { paddingHorizontal: space.screen },
  account: { flexDirection: "row", alignItems: "center", gap: space.medium, paddingHorizontal: space.screen, height: MONTH_HEIGHT },
  name: { flex: 1, minHeight: TOUCH, justifyContent: "center" },
  numbers: { fontVariant: ["tabular-nums"] },
});

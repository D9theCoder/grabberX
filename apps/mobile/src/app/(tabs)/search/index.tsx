import { albumName, spokenAlbum } from "@grabberx/shared/lib/album-name";
import { SiteTag } from "../../../ui/site-tag";
import { FlashList } from "@shopify/flash-list";
import { router } from "expo-router";
import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { albumCards } from "../../../core/library";
import { counted, matchingCards } from "../../../core/look";
import { Thumb } from "../../../gallery/thumb";
import { openScreen } from "../../../ui/go";
import { searchKind } from "../../../core/post-search";
import { openAlbumFrom } from "../../../gallery/album-origin";
import { useLibrary } from "../../../state/library-context";
import { LargeTitle } from "../../../ui/header";
import { ChevronIcon, SearchIcon } from "../../../ui/icons";
import { Screen, useTopSpace } from "../../../ui/screen";
import { SearchBar } from "../../../ui/search-bar";
import { useHideTabs, useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { space, type, useColors, useShape } from "../../../ui/theme";
import { PressGround } from "../../../ui/motion";
import { Text } from "../../../ui/text";

/** Finds an account by name, or posts by their caption or date, from the tab bar's Search button. The field takes the tab bar's place. */
export default function SearchScreen() {
  const { listing, connection } = useLibrary();
  const colors = useColors();
  const shape = useShape();
  const top = useTopSpace();
  const tabSpace = useTabSpace();
  const onScroll = useTabScroll();
  const [query, setQuery] = useState("");
  useHideTabs(true);

  const cards = useMemo(() => (listing ? albumCards(listing) : []), [listing]);
  const found = useMemo(() => matchingCards(cards, query), [cards, query]);

  const words = query.trim();
  const kind = searchKind(words);
  const asks = kind !== "nothing";
  const byDate = kind === "dates";
  const findPosts = () => {
    if (asks) openScreen({ pathname: "/search/posts", params: { q: words } });
  };

  return (
    <Screen floating={<SearchBar value={query} onChange={setQuery} onSubmit={findPosts} onClose={() => router.navigate("/")} />}>
      <FlashList onScroll={onScroll} scrollEventThrottle={16}
        data={found}
        keyExtractor={(card) => card.folder}
        extraData={connection}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingBottom: tabSpace + space.section }}
        ListHeaderComponent={
          <View style={{ paddingTop: top }}>
            <LargeTitle title="Search" />
            {asks ? (
              <PressGround
                accessibilityRole="button"
                accessibilityLabel={`Find posts with ${words}`}
                onPress={findPosts}
                ground={colors.pressed} style={[styles.row, { minHeight: shape.row }]}
              >
                <View style={[styles.cover, styles.glyph, { backgroundColor: colors.sunken, borderRadius: shape.badge }]}>
                  <SearchIcon color={colors.accent} size={22} />
                </View>
                <View style={styles.names}>
                  <Text numberOfLines={1} style={[type.body, { color: colors.ink }]}>
                    {`Posts with “${words}”`}
                  </Text>
                  <Text numberOfLines={1} style={[type.small, { color: colors.ink2 }]}>
                    {byDate ? "By the day they were posted" : "In the caption, from every account"}
                  </Text>
                </View>
                <ChevronIcon color={colors.ink3} size={16} />
              </PressGround>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          <Text style={[type.body, styles.empty, { color: colors.ink2 }]}>{listing ? "No account has that name." : ""}</Text>
        }
        renderItem={({ item }) => {
          const count = counted(item.files, "file");
          return (
            <PressGround
              accessibilityRole="button"
              accessibilityLabel={`${spokenAlbum(item)}, ${count}`}
              onPress={() => openAlbumFrom("search", item.folder)}
              ground={colors.pressed} style={[styles.row, { minHeight: shape.row }]}
            >
              <View style={[styles.cover, { backgroundColor: colors.sunken, borderRadius: shape.badge }]}>
                {item.cover ? <Thumb file={item.cover} /> : null}
              </View>
              <View style={styles.names}>
                <View style={styles.nameLine}>
                  <Text numberOfLines={1} style={[type.body, styles.name, { color: colors.ink }]}>
                    {albumName(item)}
                  </Text>
                  <SiteTag album={item} />
                </View>
                <Text numberOfLines={1} style={[type.small, { color: colors.ink2 }]}>
                  {count}
                </Text>
              </View>
              <ChevronIcon color={colors.ink3} size={16} />
            </PressGround>
          );
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  empty: { paddingHorizontal: space.screen },
  row: { flexDirection: "row", alignItems: "center", gap: space.medium, paddingHorizontal: space.screen, paddingVertical: space.tight },
  cover: { width: 48, height: 48, overflow: "hidden" },
  glyph: { alignItems: "center", justifyContent: "center" },
  names: { flex: 1 },
  nameLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1 },
});

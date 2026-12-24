import { albumName, spokenAlbum } from "@grabberx/shared/lib/album-name";
import { SiteTag } from "../../../ui/site-tag";
import { FlashList } from "@shopify/flash-list";
import { router } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { albumCards } from "../../../core/library";
import { counted, matchingCards } from "../../../core/look";
import { Thumb } from "../../../gallery/thumb";
import { openAlbumFrom } from "../../../gallery/album-origin";
import { useLibrary } from "../../../state/library-context";
import { LargeTitle } from "../../../ui/header";
import { ChevronIcon } from "../../../ui/icons";
import { Screen, useTopSpace } from "../../../ui/screen";
import { SearchBar } from "../../../ui/search-bar";
import { useHideTabs, useTabSpace } from "../../../ui/tab-space";
import { space, type, useColors, useShape } from "../../../ui/theme";
import { Text } from "../../../ui/text";

/** Finds an account by name, from the tab bar's Search button. The field takes the tab bar's place. */
export default function SearchScreen() {
  const { listing, connection } = useLibrary();
  const colors = useColors();
  const shape = useShape();
  const top = useTopSpace();
  const tabSpace = useTabSpace();
  const [query, setQuery] = useState("");
  useHideTabs(true);

  const cards = useMemo(() => (listing ? albumCards(listing) : []), [listing]);
  const found = useMemo(() => matchingCards(cards, query), [cards, query]);

  return (
    <Screen floating={<SearchBar value={query} onChange={setQuery} onClose={() => router.navigate("/")} />}>
      <FlashList
        data={found}
        keyExtractor={(card) => card.folder}
        extraData={connection}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingBottom: tabSpace + space.section }}
        ListHeaderComponent={
          <View style={{ paddingTop: top }}>
            <LargeTitle title="Search" />
          </View>
        }
        ListEmptyComponent={
          <Text style={[type.body, styles.empty, { color: colors.ink2 }]}>{listing ? "No account has that name." : ""}</Text>
        }
        renderItem={({ item }) => {
          const count = counted(item.files, "file");
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${spokenAlbum(item)}, ${count}`}
              onPress={() => openAlbumFrom("search", item.folder)}
              style={({ pressed }) => [styles.row, { minHeight: shape.row }, pressed && { backgroundColor: colors.fill }]}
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
            </Pressable>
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
  names: { flex: 1 },
  nameLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1 },
});

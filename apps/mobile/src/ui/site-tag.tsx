/** The website an album is from, in a few letters. A screen reader hears its whole name from the row or card around it. */
import { StyleSheet, View } from "react-native";
import { siteTagOf } from "@grabberx/shared/lib/album-name";
import type { NamedAlbum } from "@grabberx/shared/lib/album-name";
import { useColors, useShape } from "./theme";
import { Text } from "./text";

export function SiteTag({ album }: { album: Pick<NamedAlbum, "folder" | "site"> }) {
  const { fill, ink2 } = useColors();
  const { badge } = useShape();
  const tag = siteTagOf(album);
  if (tag === undefined) return null;
  return (
    <View style={[styles.tag, { backgroundColor: fill, borderRadius: Math.min(badge, 6) }]}>
      <Text numberOfLines={1} style={[styles.word, { color: ink2 }]}>
        {tag}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tag: { flexShrink: 0, paddingHorizontal: 5 },
  word: { fontSize: 11, lineHeight: 15, fontWeight: "500" },
});

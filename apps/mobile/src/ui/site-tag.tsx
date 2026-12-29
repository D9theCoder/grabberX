/** The website an album is from, in a few letters. A screen reader hears its whole name from the row or card around it. */
import { StyleSheet, View } from "react-native";
import { siteTagOf } from "@grabberx/shared/lib/album-name";
import type { NamedAlbum } from "@grabberx/shared/lib/album-name";
import { useColors, useShape } from "./theme";
import { BadgeWord } from "./badge";

export function SiteTag({ album }: { album: Pick<NamedAlbum, "folder" | "site"> }) {
  const { fill, ink2 } = useColors();
  const { badge } = useShape();
  const tag = siteTagOf(album);
  if (tag === undefined) return null;
  return (
    <View style={[styles.tag, { backgroundColor: fill, borderRadius: Math.min(badge, 6) }]}>
      <BadgeWord style={[styles.word, { color: ink2 }]}>{tag}</BadgeWord>
    </View>
  );
}

const styles = StyleSheet.create({
  tag: { flexShrink: 0, height: 16, justifyContent: "center", paddingHorizontal: 5 },
  word: { fontWeight: "500" },
});

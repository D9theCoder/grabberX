import { Image } from "expo-image";
import { memo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { OfflineIndexFile } from "@/lib/offline";
import { thumbSource } from "../core/api";
import { useLibrary } from "../state/library-context";
import { PlayIcon } from "../ui/icons";
import { useColors } from "../ui/theme";

/** Fills its parent with the file's 320 px thumbnail: the one saved for offline use, else the PC's. */
export const Thumb = memo(function Thumb({ file }: { file: OfflineIndexFile }) {
  const { session, connection, sync, problem } = useLibrary();
  const colors = useColors();
  const attempt = `${file.id}|${file.v}|${connection}`;
  const [failed, setFailed] = useState("");
  const saved = sync?.thumbUri(file) ?? null;

  if (!session) return null;
  if (failed === attempt) {
    return (
      <View style={styles.missing}>
        {file.kind === "video" ? <PlayIcon color={colors.ink2} size={20} /> : null}
        <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.name, { color: colors.ink2 }]}>
          {problem?.kind === "unreachable" ? "Not saved" : file.filename}
        </Text>
      </View>
    );
  }
  return (
    <Image
      source={saved ? { uri: saved } : thumbSource(session, file)}
      recyclingKey={attempt}
      cachePolicy="memory-disk"
      contentFit="cover"
      transition={0}
      onError={() => setFailed(attempt)}
      style={StyleSheet.absoluteFill}
    />
  );
});

const styles = StyleSheet.create({
  missing: { flex: 1, alignItems: "center", justifyContent: "center", padding: 4, gap: 4 },
  name: { fontSize: 11, maxWidth: "100%" },
});

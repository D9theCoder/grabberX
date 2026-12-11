import { Image } from "expo-image";
import type { ImageSource } from "expo-image";
import { memo, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { OfflineIndexFile } from "@/lib/offline";
import { thumbSource } from "../core/api";
import type { Session } from "../core/api";
import type { SyncEngine } from "../core/sync-engine";
import { useMedia } from "../state/library-context";
import { PlayIcon } from "../ui/icons";
import { Text } from "../ui/text";
import { useColors } from "../ui/theme";

/** The file's 320 px thumbnail: the one saved for offline use, else the PC's. */
export function thumbOf(file: OfflineIndexFile, session: Session, sync: SyncEngine | null): ImageSource {
  const saved = sync?.thumbUri(file) ?? null;
  return saved ? { uri: saved } : thumbSource(session, file);
}

/** Fills its parent with the file's thumbnail. */
export const Thumb = memo(function Thumb({ file }: { file: OfflineIndexFile }) {
  const { session, connection, sync, away } = useMedia();
  const colors = useColors();
  const attempt = `${file.id}|${file.v}|${connection}`;
  const [failed, setFailed] = useState("");

  if (!session) return null;
  if (failed === attempt) {
    return (
      <View style={styles.missing}>
        {file.kind === "video" ? <PlayIcon color={colors.ink2} size={20} /> : null}
        <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.name, { color: colors.ink2 }]}>
          {away ? "Not saved" : file.filename}
        </Text>
      </View>
    );
  }
  return (
    <Image
      source={thumbOf(file, session, sync)}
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

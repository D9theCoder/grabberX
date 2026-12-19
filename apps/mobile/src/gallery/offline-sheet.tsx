import { Paths } from "expo-file-system";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import { describePhoneSync } from "@grabberx/shared/lib/offline-status";
import type { SyncEngine } from "../core/sync-engine";
import { useLibrary } from "../state/library-context";
import { confirm } from "../ui/overlays";
import { TextButton } from "../ui/controls";
import { Sheet } from "../ui/overlays";
import { TOUCH, type, useColors, useShape } from "../ui/theme";
import { Text } from "../ui/text";

export function OfflineSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { sync } = useLibrary();
  return (
    <Sheet solid open={open} onClose={onClose}>
      {open && sync ? <Contents sync={sync} onClose={onClose} /> : null}
    </Sheet>
  );
}

/** Everything here changes while it is watched, so each part keeps its place whether or not it has something to say. */
function Contents({ sync, onClose }: { sync: SyncEngine; onClose: () => void }) {
  const { setSyncPaused, clearOffline, refresh } = useLibrary();
  const colors = useColors();
  const shape = useShape();
  const state = useSyncExternalStore(sync.subscribe, sync.snapshot);
  // "Check now" often finds nothing new, so the button says that it looked.
  const [askedAt, setAskedAt] = useState<number | null>(null);
  const answered = askedAt !== null && state.lastSyncedAt !== null && state.lastSyncedAt >= askedAt;
  useEffect(() => {
    if (askedAt === null) return;
    const timer = setTimeout(() => setAskedAt(null), answered ? 2000 : 4000);
    return () => clearTimeout(timer);
  }, [askedAt, answered]);

  const { headline, detail } = describePhoneSync(state);
  const { copies, thumbs } = state;
  const enabled = state.phase !== "disabled";
  const fraction = copies.planned > 0 ? Math.min(1, copies.done / copies.planned) : 0;
  const paused = state.phase === "paused";
  const saving = state.waiting === "battery";

  function confirmClear() {
    confirm({
      title: "Clear offline data?",
      body: "The saved copies and thumbnails are removed from this phone, and sync pauses. The PC keeps everything.",
      action: "Clear",
      onConfirm: () => void clearOffline(),
    });
  }

  return (
    <View style={styles.body}>
      <View style={styles.titleRow}>
        <Text accessibilityRole="header" style={[type.title, { color: colors.ink, flex: 1 }]}>
          Offline on this phone
        </Text>
        <TextButton label="Done" onPress={onClose} />
      </View>

      <Text accessibilityLiveRegion="polite" numberOfLines={2} style={[type.body, styles.headline, styles.numbers, { color: colors.ink }]}>
        {headline}
      </Text>
      <View style={[styles.rail, { backgroundColor: colors.line, opacity: enabled && copies.planned > 0 ? 1 : 0 }]}>
        <View style={[styles.done, { width: `${fraction * 100}%`, backgroundColor: colors.accent }]} />
      </View>
      <Text numberOfLines={2} style={[type.small, styles.detail, { color: colors.ink2 }]}>
        {!state.ffmpeg && enabled ? "Videos can't be prepared: the PC has no video converter." : detail}
      </Text>

      <View style={[styles.counts, { backgroundColor: colors.sunken, borderRadius: shape.field }]}>
        <Text numberOfLines={1} style={[type.small, styles.numbers, { color: colors.ink2 }]}>
          {formatCount(thumbs.done)} of {formatCount(thumbs.total)} thumbnails
        </Text>
        <Text numberOfLines={2} style={[type.small, styles.copies, styles.numbers, { color: colors.ink2 }]}>
          Offline copies: {formatCount(copies.done)}
          {copies.planned > 0 ? ` of ${formatCount(copies.planned)}` : ""}, {formatBytes(copies.bytes)}
          {copies.pending > 0 ? `, ${formatCount(copies.pending)} not made yet` : ""}
          {copies.failed > 0 ? `, ${formatCount(copies.failed)} can't be converted` : ""}
        </Text>
        <Text numberOfLines={1} style={[type.small, styles.numbers, { color: colors.ink2 }]}>
          {formatBytes(Paths.availableDiskSpace)} free on this phone
        </Text>
      </View>

      <View style={styles.buttons}>
        {paused ? (
          <Button label="Resume sync" onPress={() => setSyncPaused(false)} />
        ) : (
          <>
            {saving ? null : (
              <Button
                label={answered ? "Checked" : askedAt !== null ? "Checking…" : "Check now"}
                onPress={() => {
                  setAskedAt(Date.now());
                  sync.nudge();
                  void refresh();
                }}
              />
            )}
            <Button label="Pause sync" onPress={() => setSyncPaused(true)} />
          </>
        )}
      </View>
      <Text style={[type.small, { color: colors.ink2 }]}>
        Copies are saved while grabberX is open. Pausing stops only these copies: Google Drive previews and files you keep go on.
      </Text>
      <View style={styles.clear}>
        <TextButton label="Clear offline data" disabled={copies.done === 0 && thumbs.done === 0} onPress={confirmClear} style={styles.clearButton} />
      </View>
    </View>
  );
}

function Button({ label, onPress }: { label: string; onPress: () => void }) {
  const colors = useColors();
  const shape = useShape();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.button, { backgroundColor: colors.fill, borderRadius: shape.field }, pressed && { opacity: 0.5 }]}
    >
      <Text style={[type.label, { color: colors.accent }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: 16, paddingTop: 8, gap: 10 },
  titleRow: { flexDirection: "row", alignItems: "center" },
  headline: { height: 44 },
  rail: { height: 6, borderRadius: 3, overflow: "hidden" },
  done: { height: 6 },
  detail: { height: 36 },
  counts: { paddingHorizontal: 14, paddingVertical: 10 },
  copies: { height: 36 },
  numbers: { fontVariant: ["tabular-nums"] },
  buttons: { flexDirection: "row", gap: 8 },
  button: { flex: 1, minHeight: TOUCH, alignItems: "center", justifyContent: "center" },
  clear: { alignItems: "flex-start" },
  clearButton: { paddingHorizontal: 0 },
});

import { Paths } from "expo-file-system";
import { router } from "expo-router";
import { clearVideoCacheAsync, getCurrentVideoCacheSize } from "expo-video";
import { useState, useSyncExternalStore } from "react";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import type { SyncEngine } from "../core/sync-engine";
import { useLibrary } from "../state/library-context";
import { TextButton } from "../ui/controls";
import { Group, Row } from "../ui/group";
import { confirm } from "../ui/overlays";

const NO_SYNC = () => () => {};

/** What grabberX keeps on this phone, and what can be cleared. */
export function PhoneStorage() {
  const { sync, clearOffline } = useLibrary();
  // Read when the tab is drawn and again after a Clear: the player's cache changes only as videos play.
  const [videoCache, setVideoCache] = useState(readVideoCache);
  // The row's own hint answers: the size drops to 0 B, or it says why it couldn't.
  const [refused, setRefused] = useState(false);
  const copies = useCopies(sync);

  async function clearVideos() {
    // Refused while a player still holds part of the cache, which the viewer's would.
    const ok = await clearVideoCacheAsync().then(
      () => true,
      () => false,
    );
    setVideoCache(readVideoCache());
    setRefused(!ok);
  }

  return (
    <Group
      title="Storage on this phone"
      footer={`${formatBytes(Paths.availableDiskSpace)} free. These are copies of what the PC has; clearing only frees this phone.`}
    >
      <Row
        label="Offline copies"
        hint={copies ? `${formatCount(copies.done)} ${copies.done === 1 ? "file" : "files"}, ${formatBytes(copies.bytes)}` : "Offline isn't on for this phone."}
      >
        <TextButton
          label="Clear"
          accessibilityLabel="Clear offline copies"
          disabled={!copies || (copies.done === 0 && copies.thumbs === 0)}
          onPress={() =>
            confirm({
              title: "Clear offline data?",
              body: "The saved copies and thumbnails are removed from this phone, and sync pauses. The PC keeps everything.",
              action: "Clear",
              onConfirm: () => void clearOffline(),
            })
          }
        />
      </Row>
      <Row label="By account" hint="See what each account keeps here, and free it up.">
        <TextButton label="Manage" accessibilityLabel="Manage storage by account" onPress={() => router.push("/phone-storage")} />
      </Row>
      <Row
        label="Played videos"
        hint={refused ? "Close any video that is open, then try again." : `Kept so a video plays again quickly: ${formatBytes(videoCache)}`}
        tone={refused ? "danger" : undefined}
      >
        <TextButton label="Clear" accessibilityLabel="Clear played videos" disabled={videoCache === 0} onPress={() => void clearVideos()} />
      </Row>
    </Group>
  );
}

function readVideoCache(): number {
  try {
    return getCurrentVideoCacheSize();
  } catch {
    return 0;
  }
}

function useCopies(sync: SyncEngine | null): { done: number; bytes: number; thumbs: number } | null {
  const state = useSyncExternalStore(sync?.subscribe ?? NO_SYNC, () => sync?.snapshot() ?? null);
  if (!state || state.phase === "disabled") return null;
  return { done: state.copies.done, bytes: state.copies.bytes, thumbs: state.thumbs.done };
}

/** What is got ready before anyone asks, so opening a file waits for nothing: decoded photos and warm video players. */
import { Image } from "expo-image";
import type { ImageRef } from "expo-image";
import { clearVideoCacheAsync, createVideoPlayer, setVideoCacheSizeAsync } from "expo-video";
import type { VideoPlayer } from "expo-video";
import { useEffect, useMemo, useState } from "react";
import { Dimensions, PixelRatio } from "react-native";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { originalSource } from "../core/api";
import type { Session } from "../core/api";
import { driveCopyOf } from "../core/drive-files";
import { phoneCopyOf } from "../core/phone-files";
import { createPlayerPool } from "../core/player-pool";
import { createPreloader } from "../core/preloader";
import { forgetLsfg } from "./lsfg";
import { applySmooth, smoothsOnPc } from "./smooth";

export interface VideoClip {
  uri: string;
  headers?: Record<string, string>;
  useCaching?: boolean;
  contentType?: "progressive";
}

// Can only be set while no player exists, which is only certain as the app starts.
void setVideoCacheSizeAsync(512 * 1024 * 1024).catch(() => {});

export const videoPlayers = createPlayerPool<VideoClip, VideoPlayer>(
  () => {
    // No builder options: expo-video applies `videoChangeFrameRateStrategy` off the main thread, which crashes.
    const player = createVideoPlayer(null);
    // Voices keep their pitch at other speeds, as on the PC. expo-video's Android player starts with this off.
    player.preservesPitch = true;
    applySmooth(player);
    // Android waits for two seconds of video before it starts. From a PC on the same network a tenth is plenty.
    player.bufferOptions = { minBufferForPlayback: 0.1, preferredForwardBufferDuration: 10, prioritizeTimeOverSizeThreshold: true };
    return player;
  },
  { spares: 2, later: (task) => setTimeout(task, 300) },
);

/**
 * This phone's own file or its copy of the PC's when there is one, else the PC's file, kept on the phone as it plays.
 * With the PC out of reach, Google Drive's where this phone may read it.
 */
export function videoClipOf(session: Session, file: OfflineIndexFile, copy: string | null, away: boolean): VideoClip | null {
  const own = phoneCopyOf(file.id);
  if (own) return { uri: own.uri };
  if (copy) return { uri: copy };
  if (away) {
    const drive = driveCopyOf(file.id);
    return drive ? { uri: drive.uri, contentType: "progressive" } : null;
  }
  const { uri, headers } = originalSource(session, file);
  return { uri, headers, useCaching: true, contentType: "progressive" };
}

// Each is a bitmap no bigger than the screen, around ten megabytes.
const pictures = createPreloader<ImageRef>(5);

function wantPicture(session: Session, file: OfflineIndexFile) {
  const source = originalSource(session, file);
  // Not `Image.prefetch`: it files the download under the address, and the viewer looks under the source's cache key.
  pictures.want(source.uri, () => {
    const screen = Dimensions.get("screen");
    return Image.loadAsync(source, {
      maxWidth: PixelRatio.getPixelSizeForLayoutSize(screen.width),
      maxHeight: PixelRatio.getPixelSizeForLayoutSize(screen.height),
    });
  });
}

/** Gets a file ready to be opened: its photo decoded, or its video loading in a waiting player. */
export function prepare(session: Session, file: OfflineIndexFile, copy: string | null, away: boolean) {
  if (file.kind === "video") {
    // The PC is asked for another address once the video is on screen, so this one would be fetched for nothing.
    if (smoothsOnPc()) return;
    const clip = videoClipOf(session, file, copy, away);
    if (clip) videoPlayers.preload(clip);
  } else if (!away || phoneCopyOf(file.id) || (!copy && driveCopyOf(file.id))) {
    wantPicture(session, file);
  }
}

/** The photo, if it is decoded already. */
export function readyPicture(session: Session, file: OfflineIndexFile): ImageRef | null {
  return pictures.find(originalSource(session, file).uri)?.value ?? null;
}

/**
 * The photo decoded ahead of time: at once if it has arrived, "coming" while it is on its way, and null when it was
 * never asked for or failed, which leaves the view to load it itself.
 */
export function usePreparedPicture(uri: string, passing: boolean): ImageRef | "coming" | null {
  // Looked up once, so what a view shows doesn't change because other files have since pushed this one out. Looked
  // up again when the filmstrip lets go, which is after a photo it rested on was asked for.
  const entry = useMemo(() => pictures.find(uri), [uri, passing]);
  const [late, setLate] = useState<{ of: typeof entry; value: ImageRef | null } | null>(null);
  useEffect(() => {
    if (!entry || entry.value) return;
    let current = true;
    void entry.done.then((value) => {
      if (current) setLate({ of: entry, value });
    });
    return () => {
      current = false;
    };
  }, [entry]);
  if (!entry) return null;
  if (entry.value) return entry.value;
  return late?.of === entry ? late.value : "coming";
}

/** For unpairing: nothing of the library, or of the PC, may stay on the phone. */
export async function forgetPreparedMedia() {
  pictures.clear();
  videoPlayers.drain();
  forgetLsfg();
  // Refused while a player is still in use.
  await clearVideoCacheAsync().catch(() => {});
}

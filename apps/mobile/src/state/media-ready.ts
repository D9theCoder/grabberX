/** What is got ready before anyone asks, so opening a file waits for nothing: decoded photos and warm video players. */
import { Image } from "expo-image";
import type { ImageRef } from "expo-image";
import { clearVideoCacheAsync, createVideoPlayer, setVideoCacheSizeAsync } from "expo-video";
import type { BufferOptions, VideoPlayer } from "expo-video";
import { useEffect, useMemo, useState } from "react";
import { AppState, Dimensions, PixelRatio } from "react-native";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { originalSource, smoothFileSource } from "../core/api";
import type { Session } from "../core/api";
import { driveCopyOf } from "../core/drive-files";
import { phoneCopyOf } from "../core/phone-files";
import { smoothSourceKind } from "../core/pc-smooth";
import { resolveVideoSmooth } from "../core/playback-smooth";
import { copyOfFile, stepsAside, whoCanSmooth } from "../core/smooth-copies";
import { createPlayerPool } from "../core/player-pool";
import type { PlayerPool } from "../core/player-pool";
import { createPreloader } from "../core/preloader";
import { canSmooth, clearCopies, copyUri } from "../../modules/smooth-motion";
import { isWholeHere, wholeSource } from "./keep";
import { forgetLsfg } from "./lsfg";
import { forgetCopies, warmSavedCopy } from "./pc-copies";
import { forgetPhoneCopies } from "./phone-copies";
import { cachedCopiesNow, forgetSmoothed } from "./smooth-copies";
import { loadVideoRoom, saveVideoRoom } from "./storage";
import { attachPhoneSmooth, currentSmooth, smoothPlaybackSpeed, smoothsOnPc } from "./smooth";

export interface VideoClip {
  uri: string;
  headers?: Record<string, string>;
  useCaching?: boolean;
  contentType?: "progressive";
}

const MB = 1024 * 1024;

// Can only be set while no player exists, which is only certain as the app starts.
void setVideoCacheSizeAsync(loadVideoRoom() * MB).catch(() => {});

/**
 * How a player buffers. Android waits for two seconds of video before it starts; from a PC on the same network a tenth
 * is plenty. It then keeps 20 seconds ahead, but no more than 48 MB of it in memory, as up to three players buffer at
 * once (the one on screen and two waiting).
 */
const PLAIN_BUFFER: BufferOptions = {
  minBufferForPlayback: 0.1,
  preferredForwardBufferDuration: 20,
  maxBufferBytes: 48 * MB,
  prioritizeTimeOverSizeThreshold: false,
};

/**
 * The PC's saved smooth copies run up to ten times heavier than an original. One waits a moment longer before it starts,
 * and again after it runs dry, so it doesn't stop and start, and keeps more ahead in memory. Only the player on screen
 * plays one, and the phone keeps the rest of the copy on disk ahead of this buffer (`copyUri`).
 */
const COPY_BUFFER: BufferOptions = {
  minBufferForPlayback: 1.5,
  preferredForwardBufferDuration: 30,
  maxBufferBytes: 96 * MB,
  prioritizeTimeOverSizeThreshold: false,
};

/**
 * The PC smoothing as it sends, at speeds other than 1×. It can't be fetched ahead of how fast the PC makes it, so half
 * a second in hand before it starts, and again after it runs dry, keeps it from stopping every few frames.
 */
const STREAM_BUFFER: BufferOptions = { ...COPY_BUFFER, minBufferForPlayback: 0.5 };

const BUFFERS = { copy: COPY_BUFFER, stream: STREAM_BUFFER, plain: PLAIN_BUFFER };

const buffering = new WeakMap<VideoPlayer, BufferOptions>();

/** Sets how `player` buffers for `clip`, before it loads it. */
export function bufferFor(player: VideoPlayer, clip: VideoClip) {
  const wanted = BUFFERS[smoothSourceKind(clip.uri)];
  if (buffering.get(player) === wanted) return;
  buffering.set(player, wanted);
  player.bufferOptions = wanted;
}

/**
 * One of the PC's saved smooth copies. Read through the phone's own copy, which keeps it as it plays, apart from the
 * originals' video cache and under its own limit, so a replay or a jump back costs nothing.
 */
export function savedCopyClip(session: Session, id: string): VideoClip {
  const { uri, headers } = smoothFileSource(session, id);
  const kept = copyUri(uri, headers, id);
  return kept ? { uri: kept, contentType: "progressive" } : { uri, headers, contentType: "progressive" };
}

function makePlayer(phoneSmooth: boolean): VideoPlayer {
  // No builder options: expo-video applies `videoChangeFrameRateStrategy` off the main thread, which crashes.
  const player = createVideoPlayer(null);
  // Voices keep their pitch at other speeds, as on the PC. expo-video's Android player starts with this off.
  player.preservesPitch = true;
  if (phoneSmooth) attachPhoneSmooth(player);
  buffering.set(player, PLAIN_BUFFER);
  player.bufferOptions = PLAIN_BUFFER;
  return player;
}

const poolOptions = { spares: 2, later: (task: () => void) => setTimeout(task, 300), before: bufferFor };
/** Plain players (no native smooth hook) so cached smoothed copies and unsmoothed videos are never double-smoothed. */
const plainPlayers = createPlayerPool<VideoClip, VideoPlayer>(() => makePlayer(false), poolOptions);
/** Players with phone-side smooth motion attached, used for phone smoothing and detached fallback. */
const smoothPlayers = createPlayerPool<VideoClip, VideoPlayer>(() => makePlayer(true), poolOptions);
const poolOf = new WeakMap<VideoPlayer, PlayerPool<VideoClip, VideoPlayer>>();

export const videoPlayers = {
  preload(source: VideoClip, phoneSmooth = false) {
    (phoneSmooth ? plainPlayers : smoothPlayers).drain();
    (phoneSmooth ? smoothPlayers : plainPlayers).preload(source);
  },
  take(source: VideoClip, phoneSmooth = false): VideoPlayer {
    (phoneSmooth ? plainPlayers : smoothPlayers).drain();
    const pool = phoneSmooth ? smoothPlayers : plainPlayers;
    const player = pool.take(source);
    poolOf.set(player, pool);
    return player;
  },
  give(player: VideoPlayer) {
    const pool = poolOf.get(player) ?? plainPlayers;
    poolOf.delete(player);
    pool.give(player);
  },
  drain() {
    plainPlayers.drain();
    smoothPlayers.drain();
  },
};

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
  const source = wholeSource(session, file);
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
    const smooth = currentSmooth();
    const clip = videoClipOf(session, file, copy, away);
    // As the viewer decides: a copy kept by itself of the side that loses steps aside while the winning side can smooth.
    const entry = copyOfFile(cachedCopiesNow(), file, smooth.copyWinner);
    const can = whoCanSmooth({ canSmooth, smoothOn: smooth.on, madeOnPc: smooth.pc, away, hasPlain: clip !== null });
    const cached = entry !== null && !stepsAside(entry, smooth.copyWinner, can);
    // The PC is asked for another address once the video is on screen, unless a cached copy is already here.
    if (smoothsOnPc() && !away && !cached) {
      void warmSavedCopy(session, file, smooth, smoothPlaybackSpeed());
      return;
    }
    const plan = resolveVideoSmooth({
      canSmooth,
      smoothOn: smooth.on,
      madeOnPc: smooth.pc,
      away,
      hasPlain: clip !== null,
      cachedId: cached ? "cached" : null,
      phoneOverride: false,
    });
    if (clip && !plan.useCached) videoPlayers.preload(clip, plan.smoothOnPhone);
  } else if (!away || isWholeHere(file) || (!copy && driveCopyOf(file.id))) {
    wantPicture(session, file);
  }
}

/** The photo, if it is decoded already. */
export function readyPicture(session: Session, file: OfflineIndexFile): ImageRef | null {
  return pictures.find(wholeSource(session, file).uri)?.value ?? null;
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

/** Gives played videos another limit. False when an open video holds it back: it then counts from the next start. */
export async function setVideoRoom(mb: number): Promise<boolean> {
  saveVideoRoom(mb);
  videoPlayers.drain();
  return setVideoCacheSizeAsync(mb * MB).then(
    () => true,
    () => false,
  );
}

/** Deletes the played videos. False while a video is open, which holds part of them. */
export async function clearPlayedVideos(): Promise<boolean> {
  videoPlayers.drain();
  return clearVideoCacheAsync().then(
    () => true,
    () => false,
  );
}

/** Drops idle preloaded bitmaps and spare players when leaving the viewer or going to the background. */
export function releaseViewerMedia() {
  pictures.clear();
  videoPlayers.drain();
}

AppState.addEventListener("change", (state) => {
  if (state === "background") releaseViewerMedia();
});

/** For unpairing: nothing of the library, or of the PC, may stay on the phone. */
export async function forgetPreparedMedia() {
  pictures.clear();
  videoPlayers.drain();
  forgetLsfg();
  forgetCopies();
  forgetSmoothed();
  forgetPhoneCopies();
  await clearCopies().catch(() => {});
  // Refused while a player is still in use.
  await clearVideoCacheAsync().catch(() => {});
}

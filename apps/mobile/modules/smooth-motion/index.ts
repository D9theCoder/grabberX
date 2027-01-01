import { requireOptionalNativeModule } from "expo";
import type { VideoPlayer } from "expo-video";

export interface SmoothOptions {
  superOpt: string;
  analyseOpt: string;
  smoothOpt: string;
  halfSearch: boolean;
  /** The shorter side a video is scaled down to before smoothing; 0 keeps its own size. */
  maxShort: number;
  /** Frames a second to reach; 0 doubles the video's own. */
  target: number;
  /** Playback speed the rate in `smoothOpt` was chosen for; 1 when speed matching is off. */
  speed: number;
  /** The most frames a second of video to make, which only slow motion reaches. */
  maxFps: number;
  /** Absent means open-svpflow. LSFG and RIFE read their own fields below and `maxShort`, `target`, `speed` and `maxFps`. */
  engine?: "svpflow" | "lsfg" | "rife4";
  /** The file of the user's own LSFG shaders, as the PC or this phone translated them. */
  lsfgShaders?: string;
  /** The version of LSFG those are. */
  lsfgVersion?: "3.1" | "4";
  lsfgFlowScale?: number;
  lsfgPerformance?: boolean;
  /** The shorter side of the largest picture RIFE looks for motion in. Absent leaves it to the phone. */
  rifeDetail?: number;
}

interface Native {
  screenFps(): number;
  attach(player: VideoPlayer, options: SmoothOptions): void;
  setActive(player: VideoPlayer, active: boolean): void;
  /** Absent in builds before live GPU-tee capture. */
  setLiveCapture?(player: VideoPlayer, key: string, sourceUri: string, headers: Record<string, string>, persist: boolean): void;
  clearLiveCapture?(player: VideoPlayer): void;
  /** Absent in a build from before the phone kept the PC's smooth copies. */
  copyUri?(url: string, headers: Record<string, string>, key: string): string | null;
  copyLimit?(): number;
  setCopyLimit?(bytes: number): Promise<void>;
  copyBytes?(): Promise<number>;
  clearCopies?(): Promise<void>;
  /** Absent in a build from before them. */
  pinnedCopyBytes?(): Promise<number>;
  emptyCopies?(): Promise<void>;
  warmCopy?(url: string, headers: Record<string, string>, key: string): Promise<boolean>;
  /** Absent in a build from before copies could be cached whole. */
  cacheCopy?(url: string, headers: Record<string, string>, key: string): Promise<boolean>;
  cancelCacheCopy?(key: string): void;
  copyStatus?(key: string): Promise<CopyStatus>;
  cachedCopyKeys?(): Promise<string[]>;
  dropCopy?(key: string): Promise<void>;
  exportCopy?(key: string, uri: string): Promise<boolean>;
  /** Absent in a build from before played copies were kept whole. */
  keepPlayedCopy?(url: string, headers: Record<string, string>, key: string, unmeteredOnly: boolean): Promise<boolean>;
  stopKeepingPlayed?(): void;
  playedCopyKeys?(): Promise<string[]>;
  playedCopyLimit?(): number;
  setPlayedCopyLimit?(bytes: number): Promise<void>;
  playedCopyBytes?(): Promise<number>;
  emptyPlayedCopies?(): Promise<void>;
  /** Absent in a build from before the phone kept the videos it smooths itself. */
  exportSmoothed?(uri: string, headers: Record<string, string>, key: string, options: SmoothOptions, chargingOnly: boolean, unmeteredOnly: boolean): Promise<ExportOutcome>;
  cancelExport?(): void;
  /** Absent in a build from before the phone said why it smooths nothing. */
  trouble?(): { engine: string | null; why: string | null };
  /** Absent in a build from before RIFE. */
  hasRife?(): boolean;
  /** Absent in a build from before the phone could read a Lossless.dll itself. */
  importLsfg?(uri: string): Promise<LsfgImport>;
  importedLsfg?(): string[];
  importedLsfgBytes?(): Promise<number>;
  removeImportedLsfg?(): Promise<void>;
  addListener(event: "onCopyProgress", listener: (event: { key: string; done: number; size: number }) => void): { remove(): void };
  addListener(event: "onTrouble", listener: () => void): { remove(): void };
  addListener(event: "onExportProgress", listener: (event: { key: string; share: number }) => void): { remove(): void };
  addListener(event: "onLiveCaptured", listener: (event: { key: string; uri: string; persisted: boolean }) => void): { remove(): void };
}

/**
 * What became of a try at keeping a video this phone smooths itself: `kept`; `busy` while a video is smoothed for the
 * screen; `charger` when only while plugged in and it isn't; `wifi` when only on a network that isn't metered and it
 * isn't; `hot` when the phone is too hot; `stopped` by a change of
 * setting or a Clear; `tooBig` for the played videos' whole limit; `notNeeded` when smoothing adds no frames;
 * `unsupported` for HDR; `pinned` when it is cached on purpose already.
 */
export type ExportOutcome = "kept" | "busy" | "charger" | "wifi" | "hot" | "stopped" | "tooBig" | "notNeeded" | "unsupported" | "pinned";

/** The files of shaders made from a Lossless.dll, or why there are none, in words for the user. */
export type LsfgImport = { paths: string[] } | { error: string };

export interface CopyStatus {
  /** What is here of it, and its whole size; 0 while that isn't known. */
  bytes: number;
  size: number;
  /** Held whole by choice, so it plays without the PC. */
  cached: boolean;
}

// Absent anywhere but in the Android build.
const native = requireOptionalNativeModule<Native>("GrabberxSmooth");

export const canSmooth = native !== null;

/** Whether this phone can run RIFE. A build for an emulator hasn't got it. Asking loads its library, so not at the start. */
export const hasRife = (): boolean => native?.hasRife?.() === true;

/** Why the video on screen plays as it is although this phone should smooth it, as one word with the engine: `rife4 failed`. */
export const smoothTrouble = (): string | null => {
  const { engine, why } = native?.trouble?.() ?? {};
  return engine && why ? `${engine} ${why}` : null;
};

export function onSmoothTrouble(listener: () => void): () => void {
  if (!native?.trouble) return () => {};
  const watching = native.addListener("onTrouble", listener);
  return () => watching.remove();
}

/** The fastest the screen can refresh. */
export function screenFps(): number {
  return native?.screenFps() ?? 60;
}

/** Turns smooth motion on for a player that hasn't been given a video yet. */
export function attachSmooth(player: VideoPlayer, options: SmoothOptions): void {
  native?.attach(player, options);
}

/** Only the visible player should open an engine and compute frames; preloaded neighbours stay passthrough. */
export function setSmoothActive(player: VideoPlayer, active: boolean): void {
  native?.setActive(player, active);
}

/** Whether this build can hardware-encode live smoothed frames as they play (zero extra GPU smoothing pass). */
export const supportsLiveCapture = typeof native?.setLiveCapture === "function";

/** Arms live hardware-encoded capture on `player` for the active video. */
export function setLiveCapture(
  player: VideoPlayer,
  key: string,
  sourceUri: string,
  headers: Record<string, string>,
  persist: boolean,
): void {
  native?.setLiveCapture?.(player, key, sourceUri, headers, persist);
}

/** Disarms live capture on `player`. */
export function clearLiveCapture(player: VideoPlayer): void {
  native?.clearLiveCapture?.(player);
}

/** Subscribes to completed live-captured smooth videos. */
export function onLiveCaptured(listener: (event: { key: string; uri: string; persisted: boolean }) => void): { remove(): void } {
  return native?.addListener("onLiveCaptured", listener) ?? { remove: () => {} };
}

/** Whether this build keeps the PC's saved smooth copies on the phone as they play. */
export const keepsCopies = typeof native?.copyUri === "function";

/**
 * Where the player reads one of the PC's saved smooth copies so it is kept on the phone, apart from the originals'
 * video cache, and fetched well ahead of the picture. Null when this build can't, and the PC's address plays as before.
 */
export function copyUri(url: string, headers: Record<string, string>, key: string): string | null {
  return keepsCopies ? native!.copyUri!(url, headers, key) : null;
}

/** The most the PC's copies may take on this phone, in bytes. */
export function copyLimit(): number | null {
  return native?.copyLimit ? native.copyLimit() : null;
}

export async function setCopyLimit(bytes: number): Promise<void> {
  await native?.setCopyLimit?.(bytes);
}

/** What the PC's copies take on this phone now, in bytes. */
export async function copyBytes(): Promise<number | null> {
  return native?.copyBytes ? native.copyBytes() : null;
}

/** The part of it kept by choice, which a lower limit leaves alone. */
export async function pinnedCopyBytes(): Promise<number> {
  return native?.pinnedCopyBytes ? native.pinnedCopyBytes() : 0;
}

/** For unpairing: a copy that plays stops too. */
export async function clearCopies(): Promise<void> {
  await native?.clearCopies?.();
}

/** For Clear, also while one plays. A build from before it stops the copy that plays. */
export async function emptyCopies(): Promise<void> {
  if (native?.emptyCopies) await native.emptyCopies();
  else await clearCopies();
}

/** Whether this build can cache a copy whole, to play without the PC. */
export const cachesCopies = typeof native?.cacheCopy === "function";

/** Fetches all of a copy and holds on to it, telling how far it is. False when it was cancelled. */
export async function cacheCopy(
  url: string,
  headers: Record<string, string>,
  key: string,
  onProgress: (done: number, size: number) => void,
): Promise<boolean> {
  if (!native?.cacheCopy) return false;
  const watching = native.addListener("onCopyProgress", (event) => {
    if (event.key === key) onProgress(event.done, event.size);
  });
  try {
    return await native.cacheCopy(url, headers, key);
  } finally {
    watching.remove();
  }
}

export function cancelCacheCopy(key: string): void {
  native?.cancelCacheCopy?.(key);
}

export async function copyStatus(key: string): Promise<CopyStatus | null> {
  return native?.copyStatus ? native.copyStatus(key) : null;
}

/** The copies cached whole, by key. */
export async function cachedCopyKeys(): Promise<string[]> {
  return native?.cachedCopyKeys ? native.cachedCopyKeys() : [];
}

export async function dropCopy(key: string): Promise<void> {
  await native?.dropCopy?.(key);
}

/** Writes a copy cached whole to `uri` as one video file. False when it isn't cached. */
export async function exportCopy(key: string, uri: string): Promise<boolean> {
  return native?.exportCopy ? native.exportCopy(key, uri) : false;
}

/** Fetches the start of a copy that may be opened next, so it starts as soon as it is. */
export async function warmCopy(url: string, headers: Record<string, string>, key: string): Promise<void> {
  await native?.warmCopy?.(url, headers, key).catch(() => false);
}

/** Whether this build can keep a played copy whole, under a limit of its own. */
export const keepsPlayedCopies = typeof native?.keepPlayedCopy === "function";

/**
 * Fetches the rest of a copy that was played and keeps it whole, stopping on a metered network with `unmeteredOnly`, apart from the other copies and under the played ones'
 * own limit, where the one played longest ago goes first. True once it is kept so. False when it is cached on purpose
 * (which it then stays), too big for that limit, stopped, or this build can't; rejects when it couldn't be fetched.
 */
export async function keepPlayedCopy(url: string, headers: Record<string, string>, key: string, unmeteredOnly: boolean): Promise<boolean> {
  return native?.keepPlayedCopy ? native.keepPlayedCopy(url, headers, key, unmeteredOnly) : false;
}

/** Stops every copy being kept because it was played; what came of each goes back among the other copies. */
export function stopKeepingPlayed(): void {
  native?.stopKeepingPlayed?.();
}

/** The copies kept whole because they were played, by key. Never one cached on purpose. */
export async function playedCopyKeys(): Promise<string[]> {
  return native?.playedCopyKeys ? native.playedCopyKeys() : [];
}

/** The most the played copies may take together, in bytes; null in a build that can't keep them. */
export function playedCopyLimit(): number | null {
  return native?.playedCopyLimit ? native.playedCopyLimit() : null;
}

export async function setPlayedCopyLimit(bytes: number): Promise<void> {
  await native?.setPlayedCopyLimit?.(bytes);
}

export async function playedCopyBytes(): Promise<number | null> {
  return native?.playedCopyBytes ? native.playedCopyBytes() : null;
}

/** Their own Clear: copies cached on purpose and the other smooth videos stay. */
export async function emptyPlayedCopies(): Promise<void> {
  await native?.emptyPlayedCopies?.();
}

/** Whether this build can keep the videos this phone smooths itself, as smooth copies of their own. */
export const savesPhoneCopies = typeof native?.exportSmoothed === "function";

/**
 * Smooths the video at `uri` on this phone into a file, in the background, and keeps it among the played smooth videos
 * as `key`. Waits while a video is smoothed for the screen, with `chargingOnly` while the phone isn't plugged in, and
 * with `unmeteredOnly` while it is on a metered network such as mobile data.
 * Rejects when it failed. `onProgress` hears how far it is, 0 to 1.
 */
export async function exportSmoothed(
  uri: string,
  headers: Record<string, string>,
  key: string,
  options: SmoothOptions,
  chargingOnly: boolean,
  unmeteredOnly: boolean,
  onProgress: (share: number) => void,
): Promise<ExportOutcome> {
  if (!native?.exportSmoothed) return "unsupported";
  const watching = native.addListener("onExportProgress", (event) => {
    if (event.key === key) onProgress(event.share);
  });
  try {
    return await native.exportSmoothed(uri, headers, key, options, chargingOnly, unmeteredOnly);
  } finally {
    watching.remove();
  }
}

/** Stops the video being smoothed into a copy now; what was made of it is thrown away. */
export function cancelExport(): void {
  native?.cancelExport?.();
}

/** Whether this build can make LSFG's shaders from a Lossless.dll on the phone itself. */
export const importsLsfg = typeof native?.importLsfg === "function";

/** Makes them from the file at `uri`, in place of the ones made before, which stay when it fails. The file isn't kept. */
export async function importLsfg(uri: string): Promise<LsfgImport> {
  return native?.importLsfg ? native.importLsfg(uri) : { error: "Update grabberX on this phone first." };
}

/** The files of shaders made so, where the player reads them. */
export function importedLsfg(): string[] {
  return native?.importedLsfg?.() ?? [];
}

export async function importedLsfgBytes(): Promise<number> {
  return native?.importedLsfgBytes ? native.importedLsfgBytes() : 0;
}

export async function removeImportedLsfg(): Promise<void> {
  await native?.removeImportedLsfg?.();
}

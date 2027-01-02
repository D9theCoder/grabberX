import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { createIdleChrome } from "@/lib/idle-chrome";
import { DEFAULT_PREFS, parsePrefs, skipTarget } from "@grabberx/shared/gallery/video-player";
import type { VideoPrefs } from "@grabberx/shared/gallery/video-player";

const STORAGE_KEY = "grabberx.video-player";

const listeners = new Set<() => void>();
let stored: { raw: string | null; prefs: VideoPrefs } = { raw: null, prefs: DEFAULT_PREFS };
// Private windows and blocked site data make storage throw; the player then keeps its choices for this page only.
let storageBroken = false;
let memoryRaw: string | null = null;

function readRaw(): string | null {
  if (storageBroken) return memoryRaw;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    storageBroken = true;
    return memoryRaw;
  }
}

function getSnapshot(): VideoPrefs {
  const raw = readRaw();
  if (raw !== stored.raw) stored = { raw, prefs: parsePrefs(raw) };
  return stored.prefs;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function updateVideoPrefs(patch: Partial<VideoPrefs>): void {
  const raw = JSON.stringify({ ...getSnapshot(), ...patch });
  memoryRaw = raw;
  if (!storageBroken) {
    try {
      window.localStorage.setItem(STORAGE_KEY, raw);
    } catch {
      storageBroken = true;
    }
  }
  for (const listener of listeners) listener();
}

/**
 * Autoplay, volume and mute, kept between visits. The server snapshot is the default so a viewer that
 * renders on the server (`?file=`) hydrates cleanly; the stored values arrive right after.
 */
export function useVideoPrefs(): VideoPrefs {
  return useSyncExternalStore(subscribe, getSnapshot, () => DEFAULT_PREFS);
}

/** A play that is refused or cut short by another load is not an error worth reporting. */
export function togglePlayback(video: HTMLVideoElement | null): void {
  if (!video) return;
  if (video.paused) void video.play().catch(() => {});
  else video.pause();
}

export interface VideoState {
  time: number;
  /** 0 until the file's length is known. */
  duration: number;
  /** Where the part that is loaded from `time` on ends. */
  buffered: number;
}

const IDLE: VideoState = { time: 0, duration: 0, buffered: 0 };
const STATE_EVENTS = ["timeupdate", "progress", "seeking", "seeked", "durationchange", "loadedmetadata", "emptied", "ended"] as const;
const PLAYBACK_EVENTS = ["play", "pause", "seeking", "durationchange", "loadstart", "loadedmetadata", "emptied", "ended", "error"] as const;

export interface VideoPlayback {
  paused: boolean;
  duration: number;
  /** It has played to its end, so playing starts over. */
  ended: boolean;
  failed: boolean;
}

const IDLE_PLAYBACK: VideoPlayback = { paused: true, duration: 0, ended: false, failed: false };

/** What changes only now and then, without `timeupdate`, so transport and volume controls stay still while a video plays. */
export function useVideoPlayback(video: HTMLVideoElement | null): VideoPlayback {
  const cached = useRef<VideoPlayback>(IDLE_PLAYBACK);
  const subscribePlayback = useCallback(
    (listener: () => void) => {
      if (!video) return () => {};
      for (const name of PLAYBACK_EVENTS) video.addEventListener(name, listener);
      return () => {
        for (const name of PLAYBACK_EVENTS) video.removeEventListener(name, listener);
      };
    },
    [video],
  );
  const getPlaybackSnapshot = useCallback((): VideoPlayback => {
    if (!video) return IDLE_PLAYBACK;
    const paused = video.paused;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const { ended } = video;
    const failed = video.error !== null;
    const prev = cached.current;
    if (prev.paused === paused && prev.duration === duration && prev.ended === ended && prev.failed === failed) return prev;
    const next: VideoPlayback = { paused, duration, ended, failed };
    cached.current = next;
    return next;
  }, [video]);
  return useSyncExternalStore(subscribePlayback, getPlaybackSnapshot, () => IDLE_PLAYBACK);
}

function loadedFrom({ buffered, currentTime }: HTMLVideoElement): number {
  for (let range = 0; range < buffered.length; range++) {
    if (buffered.start(range) <= currentTime && currentTime <= buffered.end(range)) return buffered.end(range);
  }
  return currentTime;
}

/** A wait shorter than this is over before a spinner would mean anything. */
const WAITING_MS = 500;

/** Whether the picture stands still because more of the video is on its way. */
export function useBuffering(video: HTMLVideoElement | null): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!video) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      // Before there is a first picture the poster stands in, and only someone who pressed Play is waiting.
      const waiting = video.error === null && video.readyState < video.HAVE_FUTURE_DATA && (video.seeking || (!video.paused && !video.ended));
      if (!waiting) {
        clearTimeout(timer);
        timer = undefined;
        setShown(false);
      } else {
        timer ??= setTimeout(() => setShown(true), WAITING_MS);
      }
    };
    const events = ["waiting", "stalled", "seeking", "seeked", "canplay", "playing", "play", "pause", "timeupdate", "emptied", "ended", "error"] as const;
    read();
    for (const name of events) video.addEventListener(name, read);
    return () => {
      clearTimeout(timer);
      setShown(false);
      for (const name of events) video.removeEventListener(name, read);
    };
  }, [video]);
  return shown;
}

export function useVideoState(video: HTMLVideoElement | null): VideoState {
  const [read, setRead] = useState<{ of: HTMLVideoElement | null; state: VideoState }>({ of: null, state: IDLE });
  useEffect(() => {
    if (!video) return;
    const look = () => {
      const next: VideoState = {
        time: video.currentTime,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        buffered: loadedFrom(video),
      };
      setRead((previous) =>
        previous.of === video && previous.state.time === next.time && previous.state.duration === next.duration && previous.state.buffered === next.buffered
          ? previous
          : { of: video, state: next },
      );
    };
    look();
    for (const name of STATE_EVENTS) video.addEventListener(name, look);
    return () => {
      for (const name of STATE_EVENTS) video.removeEventListener(name, look);
    };
  }, [video]);
  return read.of === video ? read.state : IDLE;
}

function setPlayback(video: HTMLVideoElement, { speed, volume, muted }: { speed: number; volume: number; muted: boolean }): void {
  video.defaultPlaybackRate = speed;
  video.playbackRate = speed;
  video.volume = volume;
  video.muted = muted;
}

export function seekTo(video: HTMLVideoElement, time: number): void {
  video.currentTime = time;
}

/**
 * Pushes speed, volume and mute onto the element. Loading a source resets the playback rate to the element's
 * default, so the speed is also set as the default and re-applied once a (new) source starts loading.
 */
export function useVideoSettings(
  video: HTMLVideoElement | null,
  settings: { speed: number; volume: number; muted: boolean },
): void {
  const { speed, volume, muted } = settings;
  useEffect(() => {
    if (!video) return;
    const apply = () => setPlayback(video, { speed, volume, muted });
    apply();
    video.addEventListener("loadstart", apply);
    video.addEventListener("loadedmetadata", apply);
    return () => {
      video.removeEventListener("loadstart", apply);
      video.removeEventListener("loadedmetadata", apply);
    };
  }, [video, speed, volume, muted]);
}

/** Starts playback when a video appears (or Autoplay is switched on). Started from an effect so a late-arriving setting still works. */
export function useAutoplay(video: HTMLVideoElement | null, enabled: boolean): void {
  useEffect(() => {
    if (video && enabled && video.paused) void video.play().catch(() => {});
  }, [video, enabled]);
}

function subscribeFullscreen(listener: () => void): () => void {
  document.addEventListener("fullscreenchange", listener);
  return () => document.removeEventListener("fullscreenchange", listener);
}

const noopSubscribe = () => () => {};

export function useIsFullscreen(): boolean {
  return useSyncExternalStore(subscribeFullscreen, () => document.fullscreenElement !== null, () => false);
}

export function useCanFullscreen(): boolean {
  return useSyncExternalStore(noopSubscribe, () => document.fullscreenEnabled, () => false);
}

export interface IdleReveal {
  /** Always true while `active` is false. */
  visible: boolean;
  /** Shows the controls and starts the countdown to hide them again. */
  reveal: () => void;
  /** Spread on the viewer: what is done in it shows the controls. */
  viewerProps: {
    onPointerMoveCapture: (event: ReactPointerEvent) => void;
    onPointerDownCapture: (event: ReactPointerEvent) => void;
    onWheelCapture: () => void;
    onFocusCapture: () => void;
  };
}

/** What holds the controls while the mouse is on it: something to press or drag, not the empty room around it. */
const HOLDS = "[data-viewer-chrome] :is(button, a, input, [role=slider], [data-video-controls], [data-viewer-part=strip])";

/** Controls that fade out after a few idle seconds while `active`, and at once when the mouse leaves the window. */
export function useIdleReveal(active: boolean): IdleReveal {
  const [shown, setShown] = useState(true);
  const [chrome] = useState(() => createIdleChrome());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const update = useCallback(() => {
    const look = () => {
      clearTimeout(timer.current);
      const wait = chrome.next(performance.now(), document.querySelector(`${HOLDS}:hover`) !== null);
      setShown(chrome.shown);
      if (wait !== null) timer.current = setTimeout(look, wait);
    };
    look();
  }, [chrome]);

  const reveal = useCallback(() => {
    chrome.input(performance.now());
    if (active) update();
  }, [active, chrome, update]);

  useEffect(() => {
    if (!active) return;
    reveal();
    const root = document.documentElement;
    const leave = () => {
      chrome.leave();
      update();
    };
    const release = () => {
      chrome.release(performance.now());
      update();
    };
    root.addEventListener("mouseleave", leave);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      clearTimeout(timer.current);
      root.removeEventListener("mouseleave", leave);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      // A press that ends while something else holds the controls would never be told.
      chrome.release(performance.now());
    };
  }, [active, chrome, reveal, update]);

  const viewerProps = {
    onPointerMoveCapture: (event: ReactPointerEvent) => {
      chrome.move(event.screenX, event.screenY, performance.now(), event.buttons !== 0);
      if (active) update();
    },
    onPointerDownCapture: () => {
      chrome.press(performance.now());
      if (active) update();
    },
    onWheelCapture: reveal,
    onFocusCapture: reveal,
  };

  return { visible: !active || shown, reveal, viewerProps };
}

export interface SkipFlashState {
  side: "back" | "forward";
  seconds: number;
  id: number;
}

const FLASH_MS = 650;

/** Skips a video by a number of seconds and shows a short "-5s" / "+5s" cue on the side it went. */
export function useSkipFlash() {
  const [flash, setFlash] = useState<SkipFlashState | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const skip = useCallback((video: HTMLVideoElement | null, delta: number) => {
    if (!video) return;
    video.currentTime = skipTarget(video.currentTime, video.duration, delta);
    setFlash((previous) => ({ side: delta < 0 ? "back" : "forward", seconds: Math.abs(delta), id: (previous?.id ?? 0) + 1 }));
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setFlash(null), FLASH_MS);
  }, []);

  return { flash, skip };
}

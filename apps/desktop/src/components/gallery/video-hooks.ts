import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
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
  paused: boolean;
  time: number;
  /** 0 until the file's length is known. */
  duration: number;
}

const IDLE: VideoState = { paused: true, time: 0, duration: 0 };
const STATE_EVENTS = ["play", "pause", "timeupdate", "seeking", "seeked", "durationchange", "loadedmetadata", "emptied", "ended"] as const;
const PLAYBACK_EVENTS = ["play", "pause", "durationchange", "loadedmetadata", "emptied", "ended"] as const;

export type VideoPlayback = Pick<VideoState, "paused" | "duration">;

const IDLE_PLAYBACK: VideoPlayback = { paused: true, duration: 0 };

/** Play/pause and duration without `timeupdate`, so transport and volume controls stay still while a video plays. */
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
    const prev = cached.current;
    if (prev.paused === paused && prev.duration === duration) return prev;
    const next: VideoPlayback = { paused, duration };
    cached.current = next;
    return next;
  }, [video]);
  return useSyncExternalStore(subscribePlayback, getPlaybackSnapshot, () => IDLE_PLAYBACK);
}

export function useVideoState(video: HTMLVideoElement | null): VideoState {
  const [state, setState] = useState<VideoState>(IDLE);
  useEffect(() => {
    if (!video) {
      setState(IDLE);
      return;
    }
    const read = () => {
      const next: VideoState = {
        paused: video.paused,
        time: video.currentTime,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
      };
      setState((previous) =>
        previous.paused === next.paused && previous.time === next.time && previous.duration === next.duration ? previous : next,
      );
    };
    read();
    for (const name of STATE_EVENTS) video.addEventListener(name, read);
    return () => {
      for (const name of STATE_EVENTS) video.removeEventListener(name, read);
    };
  }, [video]);
  return state;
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
    const apply = () => {
      video.defaultPlaybackRate = speed;
      video.playbackRate = speed;
      video.volume = volume;
      video.muted = muted;
    };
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

const IDLE_HIDE_MS = 3000;

export interface IdleReveal {
  /** Always true while `active` is false. */
  visible: boolean;
  /** Shows the controls and starts the countdown to hide them again. */
  reveal: () => void;
  /** Spread on the controls' wrapper: a hovered mouse or a held finger keeps them up. */
  holdProps: {
    onPointerEnter: (event: ReactPointerEvent) => void;
    onPointerLeave: (event: ReactPointerEvent) => void;
    onPointerDown: () => void;
    onFocus: () => void;
  };
}

/** Controls that fade out after a few idle seconds while `active` (fullscreen) and come back on `reveal()`. */
export function useIdleReveal(active: boolean): IdleReveal {
  const [shown, setShown] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hovered = useRef(false);
  const pressed = useRef(false);

  const clear = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const arm = useCallback(() => {
    clear();
    if (hovered.current || pressed.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      setShown(false);
    }, IDLE_HIDE_MS);
  }, [clear]);

  const reveal = useCallback(() => {
    setShown(true);
    arm();
  }, [arm]);

  useEffect(() => {
    if (!active) return;
    arm();
    return () => {
      clear();
      hovered.current = false;
      setShown(true);
    };
  }, [active, arm, clear]);

  const holdProps = {
    onPointerEnter: (event: ReactPointerEvent) => {
      if (event.pointerType !== "mouse") return;
      hovered.current = true;
      reveal();
    },
    onPointerLeave: (event: ReactPointerEvent) => {
      if (event.pointerType !== "mouse") return;
      hovered.current = false;
      arm();
    },
    onPointerDown: () => {
      pressed.current = true;
      reveal();
      const release = () => {
        pressed.current = false;
        window.removeEventListener("pointerup", release);
        window.removeEventListener("pointercancel", release);
        arm();
      };
      window.addEventListener("pointerup", release);
      window.addEventListener("pointercancel", release);
    },
    onFocus: reveal,
  };

  return { visible: !active || shown, reveal, holdProps };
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

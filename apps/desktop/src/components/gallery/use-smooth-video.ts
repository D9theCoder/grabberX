"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { canSmooth, openSmoothStream } from "@/components/gallery/smooth-stream";
import type { SmoothStream } from "@/components/gallery/smooth-stream";
import { screenRate, watchScreenRate } from "@/components/screen-rate";

export type SmoothState = "off" | "starting" | "on" | "unneeded" | "failed";

interface Playing {
  video: HTMLVideoElement;
  url: string;
  /** The frame on screen at the change-over, held until the other source has one. */
  still: string | undefined;
}

/** The smoothed video on screen. It outlives a change of speed or algorithm, until its replacement is ready. */
interface Held {
  video: HTMLVideoElement;
  url: string;
  stream: SmoothStream | null;
}

type Info =
  | { ok: false }
  | { ok: true; needed: false; followsScreen: boolean; followsSpeed: boolean }
  | {
      ok: true;
      needed: true;
      followsScreen: boolean;
      followsSpeed: boolean;
      duration: number;
      hasAudio: boolean;
      saved: string | null;
    };

/** A speed slider passes through several speeds on its way; only where it rests is worth a stream. */
const SPEED_SETTLE_MS = 400;

function stillOf(video: HTMLVideoElement): string | undefined {
  if (video.readyState < 2 || !video.videoWidth) return undefined;
  // Before its first frame is drawn a video paints black, and that would cover the thumbnail until Play.
  if (video.getVideoPlaybackQuality().totalVideoFrames === 0) return undefined;
  const canvas = document.createElement("canvas");
  // No bigger than the screen shows: encoding a whole 4K frame here stalls the change-over.
  const scale = Math.min(1, (Math.max(video.clientWidth, video.clientHeight) * window.devicePixelRatio) / Math.max(video.videoWidth, video.videoHeight) || 1);
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.9);
}

/** Puts the picture back where it was once the new source knows its length. */
function carryOver(video: HTMLVideoElement): void {
  const time = video.currentTime;
  const playing = !video.paused;
  video.addEventListener(
    "loadedmetadata",
    () => {
      if (time > 0.05) video.currentTime = time;
      if (playing) void video.play().catch(() => {});
    },
    { once: true },
  );
}

/**
 * The `src` and poster a video should have. The original plays until the smoothed one has its first frames, so turning
 * it on never leaves the stage empty. `speed` is the playback speed, which open-svpflow can make its frames for, and
 * `choice` changes when another algorithm is picked.
 */
export function useSmoothVideo(video: HTMLVideoElement | null, enabled: boolean, account: string, path: string, speed: number, choice: number) {
  const [playing, setPlaying] = useState<Playing | null>(null);
  const [failed, setFailed] = useState<{ path: string; choice: number } | null>(null);
  const [screenChanges, setScreenChanges] = useState(0);
  const [speedChanges, setSpeedChanges] = useState(0);
  const screen = useRef(60);
  const held = useRef<Held | null>(null);
  const wantedSpeed = useRef(speed);
  const usedSpeed = useRef(speed);
  const followsSpeed = useRef(false);

  /** Back to the original file, at the same place. */
  const release = useCallback(() => {
    const current = held.current;
    if (!current) return;
    held.current = null;
    // The element stays when smoothing is turned off.
    if (current.video.isConnected) carryOver(current.video);
    current.stream?.close();
    setPlaying(null);
  }, []);

  /** Settles on the original file, and remembers not to try this video again with the same algorithm. */
  const giveUp = useCallback(() => {
    release();
    setFailed({ path, choice });
  }, [release, path, choice]);

  const hasFailed = failed?.path === path && failed.choice === choice;
  /** What is asked for now. `screenChanges`, `speedChanges` and `choice` ask for the video to be made again. */
  const request = useMemo(() => ({ video, enabled, account, path, hasFailed, screenChanges, speedChanges, choice }), [video, enabled, account, path, hasFailed, screenChanges, speedChanges, choice]);
  const [outcome, setOutcome] = useState<{ of: typeof request; state: SmoothState } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      wantedSpeed.current = speed;
      if (followsSpeed.current && usedSpeed.current !== speed) setSpeedChanges((count) => count + 1);
    }, SPEED_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [speed]);

  // Declared before the loading below, so another video is let go of before the next is asked for.
  useEffect(() => release, [video, enabled, account, path, release]);

  useEffect(() => {
    const { video, enabled, account, path, hasFailed } = request;
    if (!video || !enabled || hasFailed) return;
    const settle = (state: SmoothState) => setOutcome({ of: request, state });
    const abort = new AbortController();
    // The rate the answer was made for, when the frame rate setting follows the screen.
    let matched: number | null = null;
    const unwatch = watchScreenRate((rate) => {
      if (matched !== null && rate !== matched) setScreenChanges((count) => count + 1);
    });
    const switchTo = (url: string, stream: SmoothStream | null) => {
      const previous = held.current;
      const still = stillOf(video);
      carryOver(video);
      stream?.attach(video);
      held.current = { video, url, stream };
      setPlaying({ video, url, still });
      settle("on");
      previous?.stream?.close();
    };
    // The original goes to its resume point once it knows its length; the smoothed one has to start from there.
    const ready = async () => {
      if (video.readyState < 1) await new Promise((resolve) => video.addEventListener("loadedmetadata", resolve, { once: true }));
    };

    (async () => {
      screen.current = await screenRate();
      const asking = wantedSpeed.current;
      usedSpeed.current = asking;
      const address = `/api/smooth?${new URLSearchParams({ account, path, screen: String(screen.current), speed: String(asking) })}`;
      const info = (await (await fetch(`${address}&info=1`, { signal: abort.signal })).json()) as Info;
      if (!info.ok) return giveUp();
      followsSpeed.current = info.followsSpeed;
      if (info.followsScreen) matched = screen.current;
      if (!info.needed) {
        release();
        return settle("unneeded");
      }

      if (info.saved) {
        if (held.current?.url === info.saved) return settle("on");
        await ready();
        if (!abort.signal.aborted) switchTo(info.saved, null);
        return;
      }
      if (!canSmooth()) return settle("off");
      await ready();
      if (abort.signal.aborted) return;
      // A stream taken onto the screen lives on after this run of the effect; one still on its way doesn't.
      const own = new AbortController();
      let taken: SmoothStream | null = null;
      abort.signal.addEventListener("abort", () => {
        if (!taken) own.abort();
      });
      const hold = info.followsSpeed ? Math.min(1, asking) : 1;
      const opened: SmoothStream = await openSmoothStream({ address, duration: info.duration, hasAudio: info.hasAudio, hold }, () => video.currentTime, own.signal, () => {
        if (taken ? held.current?.stream === taken : !abort.signal.aborted) giveUp();
      });
      if (abort.signal.aborted) return opened.close();
      taken = opened;
      switchTo(opened.url, opened);
    })().catch(() => {
      if (!abort.signal.aborted) giveUp();
    });

    return () => {
      abort.abort();
      unwatch();
    };
  }, [request, release, giveUp]);

  const active = playing !== null && playing.video === video;
  let state: SmoothState = "starting";
  if (!video || !enabled) state = "off";
  else if (hasFailed) state = "failed";
  else if (outcome?.of === request) state = outcome.state;
  // With a smoothed video already on screen, it simply carries on while the next one is made ready.
  else if (active) state = "on";
  return {
    url: active ? playing.url : null,
    still: active ? playing.still : undefined,
    state,
    /** For the video element's own error event while the smoothed video is its source. */
    fail: giveUp,
  };
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { processSmoothAction, stopSmoothJobAction } from "@/app/settings/smooth-actions";
import { canSmooth, openSmoothStream } from "@/components/gallery/smooth-stream";
import type { SmoothStream } from "@/components/gallery/smooth-stream";
import { screenRate, watchScreenRate } from "@/components/screen-rate";
import type { SmoothItem } from "@grabberx/shared/lib/smooth-cache";

/** `unprocessed`, `processing` and `setup` are the AI engines', which need a saved copy before anything can play. */
export type SmoothState = "off" | "starting" | "on" | "unneeded" | "failed" | "unprocessed" | "processing" | "setup";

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
      ai: { ready: boolean; item: SmoothItem | null } | null;
    };

const POLL_MS = 1500;
/** A speed slider passes through several speeds on its way; only where it rests is worth a stream. */
const SPEED_SETTLE_MS = 400;

function stillOf(video: HTMLVideoElement): string | undefined {
  if (video.readyState < 2 || !video.videoWidth) return undefined;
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
  const [state, setState] = useState<SmoothState>("off");
  const [job, setJob] = useState<SmoothItem | null>(null);
  const [failures, setFailures] = useState(0);
  const [screenChanges, setScreenChanges] = useState(0);
  const [speedChanges, setSpeedChanges] = useState(0);
  const failedPath = useRef("");
  const last = useRef<{ path: string; enabled: boolean } | null>(null);
  /** Turning smooth motion on for the video on screen asks for it to be processed, once. */
  const asked = useRef("");
  const wake = useRef<() => void>(() => {});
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

  /** Settles on the original file, and remembers not to try this video again. */
  const giveUp = useCallback(
    (failed: string) => {
      failedPath.current = failed;
      release();
      setFailures((count) => count + 1);
    },
    [release],
  );

  useEffect(() => {
    if (last.current?.path === path && !last.current.enabled && enabled) asked.current = path;
    last.current = { path, enabled };
  }, [enabled, path]);

  useEffect(() => {
    const timer = setTimeout(() => {
      wantedSpeed.current = speed;
      if (followsSpeed.current && usedSpeed.current !== speed) setSpeedChanges((count) => count + 1);
    }, SPEED_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [speed]);

  // A failure belongs to the algorithm it happened with.
  useEffect(() => {
    failedPath.current = "";
  }, [choice]);

  // Declared before the loading below, so another video is let go of before the next is asked for.
  useEffect(() => release, [video, enabled, account, path, release]);

  useEffect(() => {
    setJob(null);
    if (!video || !enabled) {
      setState("off");
      return;
    }
    if (failedPath.current === path) {
      setState("failed");
      return;
    }
    const abort = new AbortController();
    // The rate the answer was made for, when the frame rate setting follows the screen.
    let matched: number | null = null;
    const unwatch = watchScreenRate((rate) => {
      if (matched !== null && rate !== matched) setScreenChanges((count) => count + 1);
    });
    /** Until the next look, or until something here changes what it would find. */
    const pause = (ms: number | null) =>
      new Promise<void>((resolve) => {
        // Every way out removes the abort listener: a long render polls here every 1.5 s, and each pass added one.
        const done = () => {
          clearTimeout(timer);
          abort.signal.removeEventListener("abort", done);
          resolve();
        };
        const timer = ms === null ? undefined : setTimeout(done, ms);
        wake.current = done;
        abort.signal.addEventListener("abort", done, { once: true });
      });
    const switchTo = (url: string, stream: SmoothStream | null) => {
      const previous = held.current;
      const still = stillOf(video);
      carryOver(video);
      stream?.attach(video);
      held.current = { video, url, stream };
      setPlaying({ video, url, still });
      setState("on");
      setJob(null);
      previous?.stream?.close();
    };
    // The original goes to its resume point once it knows its length; the smoothed one has to start from there.
    const ready = async () => {
      if (video.readyState < 1) await new Promise((resolve) => video.addEventListener("loadedmetadata", resolve, { once: true }));
    };

    // With a smoothed video already on screen, it simply carries on while the next one is made ready.
    if (!held.current) setState("starting");
    (async () => {
      screen.current = await screenRate();
      while (!abort.signal.aborted) {
        const asking = wantedSpeed.current;
        usedSpeed.current = asking;
        const address = `/api/smooth?${new URLSearchParams({ account, path, screen: String(screen.current), speed: String(asking) })}`;
        const info = (await (await fetch(`${address}&info=1`, { signal: abort.signal })).json()) as Info;
        if (!info.ok) return giveUp(path);
        followsSpeed.current = info.followsSpeed;
        if (info.followsScreen) matched = screen.current;
        if (!info.needed) {
          release();
          return setState("unneeded");
        }

        if (info.saved) {
          if (held.current?.url === info.saved) return setState("on");
          await ready();
          if (!abort.signal.aborted) switchTo(info.saved, null);
          return;
        }
        if (!info.ai) {
          if (!canSmooth()) return setState("off");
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
            if (taken ? held.current?.stream === taken : !abort.signal.aborted) giveUp(path);
          });
          if (abort.signal.aborted) return opened.close();
          taken = opened;
          switchTo(opened.url, opened);
          return;
        }

        release();
        const { ai } = info;
        if (!ai.ready) return setState("setup");
        if (!ai.item && asked.current === path) {
          asked.current = "";
          const result = await processSmoothAction(account, path, screen.current);
          if (!result.ok) return giveUp(path);
          continue;
        }
        setJob(ai.item);
        setState(ai.item ? "processing" : "unprocessed");
        await pause(ai.item && ai.item.state !== "failed" ? POLL_MS : null);
      }
    })().catch(() => {
      if (!abort.signal.aborted) giveUp(path);
    });

    return () => {
      abort.abort();
      unwatch();
    };
    // `failures` runs this again after one, to settle on the original; `screenChanges`, `speedChanges` and `choice`
    // to make the video they ask for.
  }, [video, enabled, account, path, failures, screenChanges, speedChanges, choice, release, giveUp]);

  const active = playing !== null && playing.video === video;
  return {
    url: active ? playing.url : null,
    still: active ? playing.still : undefined,
    state,
    /** The processing of this video, while the state is `processing`. */
    job,
    process: async () => {
      const result = await processSmoothAction(account, path, screen.current);
      wake.current();
      return result;
    },
    stop: async () => {
      if (!job) return;
      await stopSmoothJobAction(job.id);
      wake.current();
    },
    /** For the video element's own error event while the smoothed video is its source. */
    fail: () => giveUp(path),
  };
}

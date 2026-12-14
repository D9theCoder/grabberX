/**
 * Feeds a `<video>` from the smoothed stream the PC makes while it is read. A stream only runs forwards, so a seek
 * outside what has arrived starts a new one there.
 */

/** Together these have to fit the browser's video buffer, about 150 MB, at up to 30 Mbit/s. */
const AHEAD_SECONDS = 10;
const BEHIND_SECONDS = 20;
/** How far past the picture on screen the first stream has to reach before it takes over. */
const LEAD_SECONDS = 0.5;
/** A stream slower than the video never gets that far, so it takes over anyway after this long. */
const LEAD_TIMEOUT_MS = 5000;
const SEEK_SETTLE_MS = 120;
/** How much video the PC puts in each fragment (`src/server/smooth/stream.ts`). */
const FRAGMENT_SECONDS = 0.25;
const TYPES = { sound: 'video/mp4; codecs="avc1.640034,mp4a.40.2"', silent: 'video/mp4; codecs="avc1.640034"' };

export interface SmoothSource {
  /** `/api/smooth?account=…&path=…` */
  address: string;
  duration: number;
  hasAudio: boolean;
  /** How much of the usual stretch to hold, under 1 in slow motion, where a second of video takes more room. */
  hold?: number;
}

export interface SmoothStream {
  url: string;
  attach: (video: HTMLVideoElement) => void;
  close: () => void;
}

interface Run {
  start: number;
  reader: ReadableStreamDefaultReader<Uint8Array>;
  abort: AbortController;
  head: Uint8Array[];
  done: boolean;
}

export function canSmooth(): boolean {
  return typeof MediaSource !== "undefined" && MediaSource.isTypeSupported(TYPES.sound);
}

/** Counts the whole fragments that have arrived. */
function fragmentCounter(): (chunk: Uint8Array) => number {
  const header: number[] = [];
  let type = "";
  let left = 0;
  let count = 0;
  return (chunk) => {
    let at = 0;
    while (at < chunk.length) {
      if (left > 0) {
        const step = Math.min(left, chunk.length - at);
        left -= step;
        at += step;
        if (left === 0 && type === "mdat") count++;
        continue;
      }
      header.push(chunk[at++]!);
      if (header.length < 8) continue;
      left = ((header[0]! << 24) | (header[1]! << 16) | (header[2]! << 8) | header[3]!) - 8;
      type = String.fromCharCode(...header.slice(4));
      header.length = 0;
    }
    return count;
  };
}

/**
 * Starts a stream at `from`. With `playing`, it also reads until the stream reaches past the picture on screen, which
 * has moved on since it was asked for.
 */
async function request(address: string, from: number, abort: AbortController, playing?: () => number): Promise<Run> {
  const asked = performance.now();
  const response = await fetch(`${address}&start=${from.toFixed(3)}`, { signal: abort.signal, cache: "no-store" });
  if (!response.ok || !response.body) throw new Error(`The smoothed video couldn't be made (${response.status}).`);
  const start = Number(response.headers.get("x-smooth-start")) || 0;
  const reader = response.body.getReader();
  const head: Uint8Array[] = [];
  const fragments = fragmentCounter();
  let seconds = 0;
  let done = false;
  while (!done) {
    const next = await reader.read();
    done = next.done;
    if (!next.value) continue;
    head.push(next.value);
    seconds = fragments(next.value) * FRAGMENT_SECONDS;
    if (!playing || performance.now() - asked > LEAD_TIMEOUT_MS || seconds >= playing() - start + LEAD_SECONDS) break;
  }
  if (head.length === 0) throw new Error("The smoothed video came back empty.");
  return { start, reader, abort, head, done };
}

function settled(buffer: SourceBuffer): Promise<void> {
  if (!buffer.updating) return Promise.resolve();
  return new Promise((resolve) => buffer.addEventListener("updateend", () => resolve(), { once: true }));
}

/** The end of the buffered stretch that holds `time`, or null when `time` hasn't arrived. */
function bufferedTo(buffer: SourceBuffer, time: number): number | null {
  for (let index = 0; index < buffer.buffered.length; index++) {
    if (time >= buffer.buffered.start(index) - 0.25 && time <= buffer.buffered.end(index) - 0.02) return buffer.buffered.end(index);
  }
  return null;
}

export async function openSmoothStream(source: SmoothSource, playing: () => number, signal: AbortSignal, onFail: () => void): Promise<SmoothStream> {
  const first = new AbortController();
  signal.addEventListener("abort", () => first.abort(), { once: true });
  let run = await request(source.address, playing(), first, playing);

  const media = new MediaSource();
  const url = URL.createObjectURL(media);
  let video: HTMLVideoElement | null = null;
  let buffer: SourceBuffer | null = null;
  let closed = false;
  /** Bumped by every restart, so a pump that was replaced stops appending. */
  let turn = 0;
  let settle: ReturnType<typeof setTimeout> | undefined;
  /** A restart that has not had its first bytes yet. */
  let pending = false;
  let wake: (() => void) | null = null;

  const fail = () => {
    if (closed) return;
    close();
    onFail();
  };

  async function append(target: SourceBuffer, chunk: Uint8Array, mine: number): Promise<void> {
    await settled(target);
    if (closed || mine !== turn) return;
    try {
      target.appendBuffer(chunk as BufferSource);
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== "QuotaExceededError" || !video) throw error;
      // Full: make room behind the picture, or wait for it to play on.
      const keep = video.currentTime - 5;
      if (keep > 0 && target.buffered.length && target.buffered.start(0) < keep) target.remove(0, keep);
      else await new Promise((resolve) => setTimeout(resolve, 500));
      return append(target, chunk, mine);
    }
    await settled(target);
  }

  const ahead = Math.max(2.5, AHEAD_SECONDS * (source.hold ?? 1));
  const behind = Math.max(5, BEHIND_SECONDS * (source.hold ?? 1));

  async function pump(current: Run, target: SourceBuffer, mine: number): Promise<void> {
    for (const chunk of current.head) await append(target, chunk, mine);
    current.head = [];
    let done = current.done;
    while (!done && !closed && mine === turn) {
      const element = video;
      const waiting = element ? (bufferedTo(target, element.currentTime) ?? element.currentTime) - element.currentTime : 0;
      if (element && waiting > ahead) {
        // Not reading holds the whole pipeline on the PC still.
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, 500);
        });
        continue;
      }
      const next = await current.reader.read();
      done = next.done;
      if (next.value) await append(target, next.value, mine);
      if (element && element.currentTime > behind + 5 && !target.updating && target.buffered.length && target.buffered.start(0) < element.currentTime - behind - 5) {
        target.remove(0, element.currentTime - behind);
      }
    }
    if (done && !closed && mine === turn && media.readyState === "open") {
      await settled(target);
      media.endOfStream();
    }
  }

  function start(current: Run, target: SourceBuffer) {
    const mine = turn;
    run = current;
    target.timestampOffset = current.start;
    pump(current, target, mine).catch(() => {
      if (mine === turn) fail();
    });
  }

  async function restart(at: number): Promise<void> {
    if (!buffer || closed) return;
    const mine = ++turn;
    run.abort.abort();
    wake?.();
    const abort = new AbortController();
    // Held so that a later seek can cancel this one while it is still waiting for its first bytes.
    run = { ...run, abort, start: at, head: [], done: false };
    pending = true;
    const next = await request(source.address, at, abort);
    if (closed || mine !== turn) return;
    if (media.readyState === "open") buffer.abort();
    await settled(buffer);
    if (closed || mine !== turn) return;
    // Only the running stream's data is kept, so the end of the buffer is how far it has got.
    buffer.remove(0, Infinity);
    await settled(buffer);
    if (closed || mine !== turn) return;
    pending = false;
    start(next, buffer);
  }

  function onSeeking() {
    wake?.();
    clearTimeout(settle);
    settle = setTimeout(() => {
      if (!video || !buffer || closed) return;
      const at = video.currentTime;
      if (bufferedTo(buffer, at) !== null) return;
      // Just ahead of a running stream: it gets there sooner than a new one would. Anywhere else, what was trimmed
      // behind the picture included, needs a new one.
      const reach = !pending && buffer.buffered.length ? buffer.buffered.end(buffer.buffered.length - 1) : run.start;
      if (media.readyState === "open" && at >= reach - 0.25 && at <= reach + 2) return;
      restart(at).catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) fail();
      });
    }, SEEK_SETTLE_MS);
  }

  media.addEventListener(
    "sourceopen",
    () => {
      if (closed) return;
      try {
        media.duration = source.duration;
        buffer = media.addSourceBuffer(source.hasAudio ? TYPES.sound : TYPES.silent);
        start(run, buffer);
      } catch {
        fail();
      }
    },
    { once: true },
  );

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(settle);
    wake?.();
    video?.removeEventListener("seeking", onSeeking);
    run.abort.abort();
    URL.revokeObjectURL(url);
  }

  return {
    url,
    attach: (element) => {
      video = element;
      element.addEventListener("seeking", onSeeking);
    },
    close,
  };
}

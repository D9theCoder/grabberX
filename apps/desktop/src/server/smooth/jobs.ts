import "server-only";
import { createWriteStream } from "node:fs";
import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Transform } from "node:stream";
import type { Readable } from "node:stream";
import type { InterpolationSettings } from "@grabberx/shared/lib/interpolation";
import type { SmoothItem } from "@grabberx/shared/lib/smooth-cache";
import { folderKey } from "@/lib/update-spec";
import { runFfmpeg } from "@/server/offline/ffmpeg";
import type { VideoCodec } from "@/server/offline/ffmpeg";
import { resolveAccountDir } from "@/server/paths";
import { findCopy, partPath, publishCopy } from "@/server/smooth/cache";
import { renderLive } from "@/server/smooth/render";
import type { Render } from "@/server/smooth/render";
import { toolsDirFor, watchLiveStreams } from "@/server/smooth/stream";
import type { SmoothPlan, SmoothStream } from "@/server/smooth/stream";
import { getSettings } from "@/server/store";

/** Videos being made into saved copies, one at a time: the graphics card is the limit. */

export interface Work {
  key: string;
  base: string;
  fps: number;
  account: string;
  /** As in `CopyMeta`. */
  madeAs?: string;
  path: string;
  version: string;
  file: string;
  madeWith: string;
  ffmpeg: string;
  plan: SmoothPlan;
  settings: InterpolationSettings;
  codec: VideoCodec;
}

interface Job extends Work {
  state: "waiting" | "processing" | "failed";
  progress: number;
  note: string | null;
  addedAt: number;
  failedAt?: number;
  /** When frames started coming, which leaves loading and engine building out of the time left. */
  first: { at: number; progress: number } | null;
  render: Render | null;
  /** Stopped to let a video that is being watched have the card. */
  paused: boolean;
}

interface Queue {
  jobs: Job[];
  live: number;
  busy: boolean;
}

const QUEUE_KEY = Symbol.for("gather.smooth.jobs");

function queue(): Queue {
  const holder = globalThis as unknown as Record<symbol, Queue | undefined>;
  let found = holder[QUEUE_KEY];
  if (!found) {
    const made: Queue = { jobs: [], live: 0, busy: false };
    found = holder[QUEUE_KEY] = made;
    watchLiveStreams((running) => {
      made.live = running;
      if (running === 0) void pump();
      else pause(made);
    });
  }
  return found;
}

/** The jobs share the card with the stream being watched, so they wait; one is redone in little time. */
function pause(state: Queue): void {
  const job = state.jobs.find((entry) => entry.state === "processing");
  if (!job?.render) return;
  job.paused = true;
  job.render.stop();
}

/** `askedAt` orders the list on the Settings page, where a row must not jump once it is saved. */
const metaOf = (work: Work, askedAt = Date.now()) => {
  const { account, madeAs, path, version, base, fps, madeWith } = work;
  return { account, ...(madeAs === undefined ? {} : { madeAs }), path, version, base, fps, madeWith, createdAt: askedAt, watchedAt: Date.now() };
};

/** It may have been cancelled while its copy was being looked up or saved. */
function drop(state: Queue, job: Job): void {
  const at = state.jobs.indexOf(job);
  if (at >= 0) state.jobs.splice(at, 1);
}

async function pump(): Promise<void> {
  const state = queue();
  if (state.busy || state.live > 0) return;
  const job = state.jobs.find((entry) => entry.state === "waiting");
  if (!job) return;
  state.busy = true;
  Object.assign(job, { state: "processing", progress: 0, note: "Starting", first: null });
  const wanted = () => state.jobs.includes(job);
  let part: string | null = null;
  try {
    // A stream watched to its end may have made the copy while this waited.
    if (await findCopy(job.base, job.fps, false)) {
      drop(state, job);
      return;
    }
    part = await partPath(job.key);
    const libs = toolsDirFor(job.settings);
    if (!wanted()) return;
    if (job.paused || state.live > 0) {
      Object.assign(job, { state: "waiting", paused: false, note: null });
      return;
    }
    const request = {
      ffmpeg: job.ffmpeg,
      file: job.file,
      out: part,
      plan: job.plan,
      settings: job.settings,
      codec: job.codec,
      onProgress: (progress: number) => {
        job.progress = progress;
        job.note = null;
        if (!job.first && progress > 0) job.first = { at: Date.now(), progress };
      },
    };
    if (libs === null) throw new Error("Smooth motion isn't available in this build.");
    job.render = renderLive(libs, request);
    await job.render.done;
    if (!wanted()) return;
    await publishCopy(part, job.key, metaOf(job, job.addedAt));
    drop(state, job);
  } catch (error) {
    if (job.paused) Object.assign(job, { state: "waiting", paused: false, progress: 0, note: null });
    else Object.assign(job, { state: "failed", failedAt: Date.now(), note: error instanceof Error ? error.message : "This video couldn't be processed." });
  } finally {
    job.render = null;
    if (part) await rm(part, { force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    state.busy = false;
    void pump();
  }
}

/** A failed video is listed this long, so there is time to see why and try again. */
const FAILED_KEPT_MS = 24 * 60 * 60_000;

function dropOldFailures(state: Queue): void {
  const now = Date.now();
  for (const job of [...state.jobs]) if (job.state === "failed" && now - (job.failedAt ?? now) > FAILED_KEPT_MS) drop(state, job);
}

/** A phone can't line up more than this. */
const PHONE_WAITING_MAX = 20;

/** As `enqueue`, for a phone: false when enough videos are waiting already. */
export function enqueueForPhone(work: Work): boolean {
  const { jobs } = queue();
  const waiting = jobs.filter((job) => job.state === "waiting" && job.key !== work.key).length;
  if (waiting >= PHONE_WAITING_MAX) return false;
  enqueue(work, true);
  return true;
}

/** `first`: the video someone is waiting for goes ahead of the rest of the queue. */
export function enqueue(work: Work, first = false): void {
  const state = queue();
  dropOldFailures(state);
  let job = state.jobs.find((entry) => entry.key === work.key);
  if (job) {
    if (job.state === "processing") return;
    Object.assign(job, { state: "waiting", note: null, progress: 0 });
    if (first) state.jobs.splice(state.jobs.indexOf(job), 1);
    else return void pump();
  } else {
    job = { ...work, state: "waiting", progress: 0, note: null, addedAt: Date.now(), first: null, render: null, paused: false };
  }
  if (first) state.jobs.unshift(job);
  else state.jobs.push(job);
  void pump();
}

export function cancelJob(key: string): void {
  const state = queue();
  const index = state.jobs.findIndex((entry) => entry.key === key);
  if (index < 0) return;
  const [job] = state.jobs.splice(index, 1);
  job!.render?.stop();
}

/** Videos waiting in the queue go along when their account gets another name. */
export async function renameInJobs(from: string, to: string): Promise<void> {
  const { jobs } = queue();
  const { mediaRoot } = await getSettings();
  for (const job of jobs) {
    if (folderKey(job.account) !== folderKey(from)) continue;
    Object.assign(job, { account: to, madeAs: job.madeAs ?? job.account, file: join(resolveAccountDir(mediaRoot, to), ...job.path.split("/")) });
  }
}

/** For quitting: the processes making a video would otherwise carry on without the app. The queue is not kept. */
export function cancelAllJobs(): void {
  for (const job of [...queue().jobs]) cancelJob(job.key);
}

function itemOf(job: Job): SmoothItem {
  const made = job.first ? job.progress - job.first.progress : 0;
  const left = job.first && made > 0.01 ? ((1 - job.progress) * (Date.now() - job.first.at)) / 1000 / made : null;
  return {
    id: job.key,
    account: job.account,
    path: job.path,
    version: job.version,
    madeWith: job.madeWith,
    state: job.state,
    progress: job.progress,
    left,
    note: job.note,
    bytes: null,
    addedAt: job.addedAt,
  };
}

export function jobItems(): SmoothItem[] {
  dropOldFailures(queue());
  return queue().jobs.map(itemOf);
}

/** A live stream stopped sooner than this was only flicked past, and isn't worth finishing. */
const WATCHED_MS = 5000;

/**
 * Keeps a copy of a stream that starts at the beginning. Watched to the end, the stream itself becomes the copy;
 * stopped part way, the video is made again in the background once nothing is playing (when `finishInBackground` is on).
 */
export function keepStream(stream: SmoothStream, work: Work, fromStart: boolean, finishInBackground = true): Readable {
  const began = Date.now();
  const finishLater = () => {
    if (finishInBackground && Date.now() - began >= WATCHED_MS) enqueue(work);
  };
  if (!fromStart) {
    // Watched to its end or not, this stream lacks the beginning, so the copy still has to be made.
    if (finishInBackground) void stream.done.then(finishLater);
    return stream.body;
  }

  let failed = false;
  const opened = partPath(work.key).then((part) => {
    const file = createWriteStream(part);
    file.on("error", () => {
      failed = true;
    });
    return { part, file };
  });
  // A copy that can't be opened must not reach the player; the failure is logged below, once the stream ends.
  opened.catch(() => {});
  const tee = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const pass = () => done(null, chunk);
      void opened.then(({ file }) => {
        if (failed || file.destroyed) return pass();
        // Passed on once written, so a slow disk slows the stream rather than filling memory.
        file.write(chunk, pass);
      }, pass);
    },
  });
  const passed = new Promise<boolean>((resolve) => {
    tee.once("finish", () => resolve(true));
    tee.once("close", () => resolve(false));
  });
  stream.body.on("error", (error) => tee.destroy(error));
  stream.body.pipe(tee);

  void (async () => {
    const [whole, through] = await Promise.all([stream.done, passed]);
    const { part, file } = await opened;
    await new Promise<void>((resolve) => {
      if (file.closed) resolve();
      else file.end(() => resolve());
    });
    const sound = whole && through && !failed && (await stat(part).catch(() => null))?.size;
    const remuxed = sound ? await partPath(work.key) : null;
    try {
      if (remuxed) {
        // The stream's fragments have no index, so seeking in it would be slow and its length unknown.
        const done = await runFfmpeg(work.ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-i", part, "-c", "copy", "-movflags", "+faststart", "-f", "mp4", remuxed], {
          timeoutMs: 10 * 60_000,
        });
        if (done.ok) {
          await publishCopy(remuxed, work.key, metaOf(work));
          cancelJob(work.key);
          return;
        }
      }
      finishLater();
    } finally {
      await rm(part, { force: true }).catch(() => {});
      if (remuxed) await rm(remuxed, { force: true }).catch(() => {});
    }
  })().catch((error: unknown) => console.error("grabberX: could not keep the smoothed video.", error));

  return tee;
}

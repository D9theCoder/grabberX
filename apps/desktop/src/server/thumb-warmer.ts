import "server-only";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import type { MediaFile } from "@grabberx/shared/lib/media-types";
import { compareNames } from "@grabberx/shared/lib/post-info";
import { listAccounts } from "@/server/library";
import { completeMeta, recordDuration } from "@/server/media-index";
import { resolveAccountDir } from "@/server/paths";
import { mapLimit } from "@/server/pool";
import { getSettings } from "@/server/store";
import { getThumbnail, hasThumbnail, thumbnailsAvailable, thumbnailsBusy } from "@/server/thumbs";
import { captureVideoPoster, findFfmpeg } from "@/server/video-poster";
import { folderChanges } from "@/server/warm-signal";

/**
 * Builds image sizes and 480 px thumbnails in the background, a few files at a time, so an account's gallery
 * opens with everything cached. When ffmpeg is available it also captures video posters and records their
 * length; without it the browser captures one the first time a desktop tile loads the video. It runs after
 * each download and once shortly after start, and it steps aside whenever the grid is asking for thumbnails.
 */

const START_DELAY_MS = 5_000;
const IMAGE_CONCURRENCY = 3;
const VIDEO_CONCURRENCY = 2;
const BUSY_WAIT_MS = 300;
const STAT_CONCURRENCY = 64;
const BUDGET_WINDOW_BYTES = 768 * 1024 * 1024;
/** Reset the warm-up byte budget every 24 hours so long-lived tray sessions keep warming new downloads. */
const BUDGET_WINDOW_MS = 24 * 60 * 60 * 1000;

interface VideoBatch {
  dir: string;
  files: MediaFile[];
}

const queue: string[] = [];
const videoQueue: VideoBatch[] = [];
const failedPosters = new Set<string>();
let running = false;
let started = false;
let warmedBytes = 0;
let budgetStartedAt = Date.now();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function refreshBudget(): void {
  const now = Date.now();
  if (now - budgetStartedAt >= BUDGET_WINDOW_MS) {
    warmedBytes = 0;
    budgetStartedAt = now;
  }
}

function enqueue(dir: string) {
  refreshBudget();
  if (!queue.includes(dir)) queue.push(dir);
  void drain();
}

function enqueueVideos(dir: string, files: MediaFile[]) {
  const existing = videoQueue.find((batch) => batch.dir === dir);
  if (existing) {
    existing.files = files;
    return;
  }
  videoQueue.push({ dir, files });
}

async function drain() {
  if (running) return;
  running = true;
  try {
    // Images go first for every queued folder; video posters wait until no image folder is waiting.
    while (queue.length > 0 || videoQueue.length > 0) {
      refreshBudget();
      if (warmedBytes >= BUDGET_WINDOW_BYTES) break;
      if (queue.length > 0) await warmTree(queue.shift()!);
      else await warmVideos(videoQueue.shift()!);
    }
  } catch (error) {
    console.error("grabberX: the thumbnail warm-up stopped.", error);
  } finally {
    running = false;
  }
}

async function warmTree(dir: string) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const candidates: { name: string; kind: NonNullable<ReturnType<typeof mediaKindOf>> }[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    if (entry.isDirectory()) {
      await warmTree(join(dir, entry.name));
      continue;
    }
    const kind = entry.isFile() ? mediaKindOf(entry.name) : null;
    if (kind) candidates.push({ name: entry.name, kind });
  }
  // A few at a time, like the gallery's own walk: one by one, a big account's folder took thousands of round trips.
  const stats = await mapLimit(candidates, STAT_CONCURRENCY, ({ name }) => stat(join(dir, name)).catch(() => null));
  const files: MediaFile[] = [];
  for (const [index, { name, kind }] of candidates.entries()) {
    const info = stats[index];
    if (info) files.push({ name, size: info.size, mtimeMs: info.mtimeMs, kind });
  }
  if (files.length === 0) return;
  await completeMeta(dir, files);
  const newestFirst = (a: MediaFile, b: MediaFile) => compareNames(b.name, a.name);
  const images = files.filter((file) => file.kind === "image").sort(newestFirst);
  await runPool(images, IMAGE_CONCURRENCY, async (file) => {
    const full = join(dir, file.name);
    if (await hasThumbnail(full, 480, file)) return;
    while (thumbnailsBusy()) await sleep(BUSY_WAIT_MS);
    const bytes = await getThumbnail(full, 480, file, "idle");
    if (bytes) warmedBytes += bytes.length;
  });
  if (warmedBytes >= BUDGET_WINDOW_BYTES) return;

  // ffmpeg is optional; without it the desktop browser captures a poster the first time the tile is viewed.
  // Videos wait in their own queue so one account's ffmpeg pass never delays another account's images.
  const videos = files.filter((file) => file.kind === "video").sort(newestFirst);
  if (videos.length > 0) enqueueVideos(dir, videos);
}

async function warmVideos({ dir, files }: VideoBatch) {
  if (!(await thumbnailsAvailable())) return;
  const ffmpeg = await findFfmpeg();
  if (ffmpeg === null) return;
  await runPool(files, VIDEO_CONCURRENCY, async (file) => {
    const full = join(dir, file.name);
    if (await hasThumbnail(full, 480, file)) return;
    const key = `${full}|${file.size}|${Math.floor(file.mtimeMs)}`;
    // A corrupt or unreadable video is tried once per session, not after every run.
    if (failedPosters.has(key)) return;
    while (thumbnailsBusy()) await sleep(BUSY_WAIT_MS);
    const poster = await captureVideoPoster(ffmpeg, full, file);
    if (poster === null) {
      failedPosters.add(key);
      return;
    }
    warmedBytes += poster.bytes;
    if (poster.seconds !== null) await recordDuration(dir, file, poster.seconds);
  });
}

/** Hands items out in order to a few workers; each stops taking new ones once the byte budget is spent. */
async function runPool<T>(items: T[], concurrency: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      refreshBudget();
      if (warmedBytes >= BUDGET_WINDOW_BYTES) return;
      await work(items[next++]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
}

export function startThumbWarmer(): void {
  if (started || process.env.GATHER_NO_WARM === "1") return;
  started = true;
  folderChanges.on("changed", (dir: string) => enqueue(dir));
  setTimeout(() => {
    void (async () => {
      const settings = await getSettings();
      for (const account of await listAccounts()) {
        if (account.remote) continue;
        try {
          enqueue(resolveAccountDir(settings.mediaRoot, account.folder));
        } catch {
          /* not an account folder */
        }
      }
    })().catch((error: unknown) => console.error("grabberX: could not start the thumbnail warm-up.", error));
  }, START_DELAY_MS).unref();
}

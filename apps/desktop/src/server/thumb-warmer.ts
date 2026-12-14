import "server-only";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import type { MediaFile, MediaKind } from "@grabberx/shared/lib/media-types";
import { compareNames } from "@grabberx/shared/lib/post-info";
import { listAccounts } from "@/server/library";
import { statAll } from "@/server/media";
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
const BUDGET_WINDOW_BYTES = 768 * 1024 * 1024;
/** Reset the warm-up byte budget every 24 hours so long-lived tray sessions keep warming new downloads. */
const BUDGET_WINDOW_MS = 24 * 60 * 60 * 1000;

const queue: string[] = [];
const videoQueue: { dir: string; files: MediaFile[] }[] = [];
const failedPosters = new Set<string>();
let running = false;
let started = false;
let warmedBytes = 0;
let budgetStartedAt = Date.now();

function spent(): boolean {
  const now = Date.now();
  if (now - budgetStartedAt >= BUDGET_WINDOW_MS) {
    warmedBytes = 0;
    budgetStartedAt = now;
  }
  return warmedBytes >= BUDGET_WINDOW_BYTES;
}

async function stepAside() {
  while (thumbnailsBusy()) await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT_MS));
}

function enqueue(dir: string) {
  if (!queue.includes(dir)) queue.push(dir);
  void drain();
}

async function drain() {
  if (running) return;
  running = true;
  try {
    // Images go first for every queued folder; video posters wait until no image folder is waiting.
    while ((queue.length > 0 || videoQueue.length > 0) && !spent()) {
      if (queue.length > 0) await warmTree(queue.shift()!);
      else await warmVideos(videoQueue.shift()!);
    }
  } catch (error) {
    console.error("grabberX: the thumbnail warm-up stopped.", error);
  } finally {
    running = false;
  }
}

/** Hands items out in order to a few workers; none takes a new one once the byte budget is spent. */
async function warmEach<T>(items: T[], concurrency: number, work: (item: T) => Promise<void>): Promise<void> {
  await mapLimit(items, concurrency, async (item) => {
    if (!spent()) await work(item);
  });
}

async function warmTree(dir: string) {
  const candidates: { name: string; kind: MediaKind }[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (entry.name.startsWith(".")) continue;
    if (entry.isDirectory()) await warmTree(join(dir, entry.name));
    const kind = entry.isFile() ? mediaKindOf(entry.name) : null;
    if (kind) candidates.push({ name: entry.name, kind });
  }
  const stats = await statAll(candidates.map(({ name }) => join(dir, name)));
  const files: MediaFile[] = candidates.flatMap(({ name, kind }, index) => {
    const info = stats[index];
    return info ? [{ name, size: info.size, mtimeMs: info.mtimeMs, kind }] : [];
  });
  if (files.length === 0) return;
  await completeMeta(dir, files);
  const newestFirst = files.toSorted((a, b) => compareNames(b.name, a.name));
  await warmEach(newestFirst.filter((file) => file.kind === "image"), IMAGE_CONCURRENCY, async (file) => {
    const full = join(dir, file.name);
    if (await hasThumbnail(full, 480, file)) return;
    await stepAside();
    warmedBytes += (await getThumbnail(full, 480, file, "idle"))?.length ?? 0;
  });
  if (spent()) return;

  // ffmpeg is optional; without it the desktop browser captures a poster the first time the tile is viewed.
  // Videos wait in their own queue so one account's ffmpeg pass never delays another account's images.
  const videos = newestFirst.filter((file) => file.kind === "video");
  if (videos.length === 0) return;
  const waiting = videoQueue.find((batch) => batch.dir === dir);
  if (waiting) waiting.files = videos;
  else videoQueue.push({ dir, files: videos });
}

async function warmVideos({ dir, files }: { dir: string; files: MediaFile[] }) {
  if (!(await thumbnailsAvailable())) return;
  const ffmpeg = await findFfmpeg();
  if (ffmpeg === null) return;
  await warmEach(files, VIDEO_CONCURRENCY, async (file) => {
    const full = join(dir, file.name);
    if (await hasThumbnail(full, 480, file)) return;
    const key = `${full}|${file.size}|${Math.floor(file.mtimeMs)}`;
    // A corrupt or unreadable video is tried once per session, not after every run.
    if (failedPosters.has(key)) return;
    await stepAside();
    const poster = await captureVideoPoster(ffmpeg, full, file);
    if (poster === null) {
      failedPosters.add(key);
      return;
    }
    warmedBytes += poster.bytes;
    if (poster.seconds !== null) await recordDuration(dir, file, poster.seconds);
  });
}

export function startThumbWarmer(): void {
  if (started || process.env.GATHER_NO_WARM === "1") return;
  started = true;
  folderChanges.on("changed", enqueue);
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

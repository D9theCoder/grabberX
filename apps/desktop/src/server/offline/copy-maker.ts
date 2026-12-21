import "server-only";
import { stat } from "node:fs/promises";
import { cpus } from "node:os";
import { join } from "node:path";
import type { MediaKind } from "@grabberx/shared/lib/media-types";
import { OFFLINE_QUALITY_SPECS, offlinePresetId, offlineRelPath } from "@grabberx/shared/lib/offline";
import type { OfflineIndexFile, OfflineQuality } from "@grabberx/shared/lib/offline";
import { getDerivativeCache, offlineCopyKey } from "@/server/offline/cache";
import type { CachedCopy } from "@/server/offline/cache";
import { clearOfflineFailure, hasOfflineFailure, loadOfflineFailures, offlineRetryAt, recordOfflineFailure } from "@/server/offline/failures";
import { detectGpuEncoder } from "@/server/offline/ffmpeg";
import { prepareImage } from "@/server/offline/images";
import { relistAccount } from "@/server/offline/index";
import { getCopiesLimitMB, retireAutomaticCopies } from "@/server/offline/settings";
import { prepareVideo } from "@/server/offline/videos";
import { resolveAccountDir } from "@/server/paths";
import { globalSingleton } from "@/server/singleton";
import { getSettings } from "@/server/store";
import { findFfmpeg } from "@/server/video-poster";

/** How long a file is left alone when it changed since it was listed, or the system refused to copy it. */
const SKIP_MS = 10 * 60_000;
/** How many copies are made at once. */
const AT_ONCE: Record<MediaKind, number> = { image: 2, video: 1 };
/** How long a copy is safe from being cleared after the phone last asked for it. */
const ASKED_KEPT_MS = 60 * 60_000;

type CopyFile = Pick<OfflineIndexFile, "id" | "account" | "folder" | "filename" | "kind" | "size" | "mtime" | "v">;

interface Job {
  file: CopyFile;
  key: string;
  quality: OfflineQuality;
  settled: Promise<void>;
  settle: () => void;
}

/**
 * The copies phones asked for lately that stay in the cache whatever its limit says, newest first, while they fit it.
 * The newest one always stays: one dropped as soon as it is made would never reach the phone, which would ask for it
 * again and again.
 */
export function askedToKeep(askedAt: ReadonlyMap<string, number>, bytesOf: (key: string) => number, limitBytes: number): string[] {
  let room = limitBytes;
  const kept: string[] = [];
  for (const [key] of [...askedAt].sort((a, b) => b[1] - a[1])) {
    const bytes = bytesOf(key);
    if (bytes === 0 || (bytes > room && kept.length > 0)) continue;
    room -= bytes;
    kept.push(key);
  }
  return kept;
}

const pathOf = (file: Pick<CopyFile, "folder" | "filename">) => offlineRelPath(file.folder, file.filename);
const keyOf = (file: Omit<CopyFile, "size" | "mtime">, quality: OfflineQuality) =>
  offlineCopyKey(file.account, pathOf(file), file.v, offlinePresetId(file.kind, quality));

/** The type a file served as it is goes out with. */
function passExt(name: string, contentType?: string): string {
  const ext = contentType ? contentType.slice("image/".length) : name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return ext === "png" || ext === "webp" || ext === "gif" ? ext : "jpeg";
}

/** The type an original video goes out with, when the quality says to send files as they are. */
function videoExt(name: string): string {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return ext === "webm" || ext === "mov" ? ext : "mp4";
}

async function sourceUnchanged(path: string, file: CopyFile): Promise<boolean> {
  const info = await stat(path).catch(() => null);
  return info !== null && info.size === file.size && Math.floor(info.mtimeMs) === file.mtime;
}

/** The file's path on disk, or null when it cannot be resolved inside its account. */
function resolvePath(mediaRoot: string, file: CopyFile): string | null {
  try {
    return join(resolveAccountDir(mediaRoot, file.account), ...pathOf(file).split("/"));
  } catch {
    return null;
  }
}

/** Makes smaller copies of the files a person picked on a phone. It does nothing until one is asked for. */
export class CopyMaker {
  private readonly cache = getDerivativeCache();
  private readonly controller = new AbortController();
  /** Copies waiting or being made, by copy key, in the order they were asked for. */
  private readonly jobs = new Map<string, Job>();
  private readonly running = new Set<Job>();
  private readonly askedAt = new Map<string, number>();
  private readonly skipUntil = new Map<string, number>();
  private noFfmpeg = false;

  /** The copies are read from a folder; the cache loads it before the first answer. */
  private async ready(): Promise<void> {
    await retireAutomaticCopies();
    const [, , exe] = await Promise.all([this.cache.load(), loadOfflineFailures(), findFfmpeg()]);
    this.noFfmpeg = exe === null;
  }

  async stop(): Promise<void> {
    this.controller.abort();
    const running = [...this.running].map((job) => job.settled);
    for (const job of this.jobs.values()) if (!this.running.has(job)) job.settle();
    this.jobs.clear();
    await Promise.all(running);
  }

  /** A copy of one file, made now if there is none. Waits up to `waitMs` for it, as a person is waiting too. */
  async request(file: CopyFile, quality: OfflineQuality, waitMs: number): Promise<CachedCopy | "preparing" | "refused"> {
    await this.ready();
    const key = keyOf(file, quality);
    this.askedAt.set(key, Date.now());
    const answer = () => this.cache.get(key) ?? (this.isFailed(file.kind, key, quality) ? "refused" : null);
    const known = answer();
    if (known) return known;
    if (this.controller.signal.aborted || this.retryDelay(file, quality) > 0) return "preparing";

    let job = this.jobs.get(key);
    if (!job) {
      let settle = () => {};
      const settled = new Promise<void>((resolve) => (settle = resolve));
      job = { file, key, quality, settled, settle };
      this.jobs.set(key, job);
      this.startNext(file.kind);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([job.settled, new Promise((resolve) => (timer = setTimeout(resolve, waitMs)))]);
    clearTimeout(timer);
    return answer() ?? "preparing";
  }

  /**
   * How long until the PC tries this copy again after it failed, in milliseconds; 0 when it is being made or only
   * waits for its turn. A phone told "preparing" can wait this long instead of asking every few seconds.
   */
  retryDelay(file: Omit<CopyFile, "size" | "mtime">, quality: OfflineQuality): number {
    const now = Date.now();
    return Math.max(0, (this.skipUntil.get(file.id) ?? 0) - now, offlineRetryAt(keyOf(file, quality)) - now);
  }

  get ffmpegMissing(): boolean {
    return this.noFfmpeg;
  }

  private isFailed(kind: MediaKind, key: string, quality: OfflineQuality): boolean {
    return (kind === "video" && this.noFfmpeg && !OFFLINE_QUALITY_SPECS[quality].keep) || hasOfflineFailure(key);
  }

  private startNext(kind: MediaKind): void {
    const busy = [...this.running].filter((job) => job.file.kind === kind);
    if (this.controller.signal.aborted || busy.length >= AT_ONCE[kind]) return;
    // One file in two qualities is made one after the other: both would read the same original.
    const next = [...this.jobs.values()].find(
      (job) => job.file.kind === kind && !this.running.has(job) && !busy.some((other) => other.file.id === job.file.id),
    );
    if (!next) return;
    this.running.add(next);
    void this.run(next).finally(() => {
      this.running.delete(next);
      if (this.jobs.get(next.key) === next) this.jobs.delete(next.key);
      next.settle();
      this.startNext(kind);
    });
    this.startNext(kind);
  }

  private async run(job: Job): Promise<void> {
    const { file, key } = job;
    let fullPath: string | null = null;
    const skip = () => this.skipUntil.set(file.id, Date.now() + SKIP_MS);
    try {
      const { mediaRoot } = await getSettings();
      fullPath = resolvePath(mediaRoot, file);
      if (!fullPath || !(await sourceUnchanged(fullPath, file))) {
        // It moved or changed since the phone's listing was made.
        skip();
        if (fullPath) await relistAccount(resolveAccountDir(mediaRoot, file.account));
        return;
      }
      await this.makeCopy(job, fullPath);
      await this.keepToLimit();
    } catch (error) {
      if (this.controller.signal.aborted) return;
      // A system error (a locked file, a full disk) says nothing about the file; an error from the decoder does.
      if ((error as NodeJS.ErrnoException).code !== undefined) skip();
      // A still picture the decoder rejects will be rejected again, so it is not retried; a video may fail for a passing reason.
      else if (fullPath !== null && (await sourceUnchanged(fullPath, file))) await recordOfflineFailure(key, { settled: file.kind === "image" });
      console.error(`grabberX: could not make the copy of ${file.id} for a phone.`, error);
    }
  }

  async keepToLimit(): Promise<void> {
    await this.cache.load();
    const limit = (await getCopiesLimitMB()) * 1024 * 1024;
    if (this.cache.bytes <= limit) return;
    const now = Date.now();
    for (const [key, at] of this.askedAt) if (now - at >= ASKED_KEPT_MS) this.askedAt.delete(key);
    const onDisk = (key: string) => {
      const copy = this.cache.get(key);
      return copy?.kind === "file" ? copy.size : 0;
    };
    await this.cache.prune(limit, new Set(askedToKeep(this.askedAt, onDisk, limit)));
  }

  private async makeCopy(job: Job, fullPath: string): Promise<void> {
    const { file, key } = job;
    const { signal } = this.controller;
    const spec = OFFLINE_QUALITY_SPECS[job.quality];

    if (spec.keep) {
      // The quality that sends files as they are: nothing to make, only a marker that says so.
      await this.cache.recordPass(key, file.size, file.kind === "image" ? passExt(file.filename) : videoExt(file.filename));
      return clearOfflineFailure(key);
    }

    if (file.kind === "image") {
      const result = await prepareImage(fullPath, file.size, spec);
      if (signal.aborted) return;
      if (result === null || result.kind === "pass") {
        // null: sharp did not load, so the original goes out for now without remembering that choice.
        await this.cache.recordPass(key, file.size, passExt(file.filename, result?.contentType), result !== null);
      } else {
        await this.cache.writeBytes(key, result.ext, result.bytes);
      }
      return clearOfflineFailure(key);
    }

    const exe = await findFfmpeg();
    if (!exe) {
      this.noFfmpeg = true;
      return;
    }
    const result = await prepareVideo({
      exe,
      sourcePath: fullPath,
      sourceSize: file.size,
      fileName: file.filename,
      outputPath: this.cache.pathFor(key, "mp4"),
      spec,
      gpu: await detectGpuEncoder(exe),
      threads: Math.max(1, Math.floor(cpus().length / 2)),
      signal,
    });
    if (result.kind === "aborted") return;
    if (result.kind === "pass") await this.cache.recordPass(key, file.size, "mp4");
    else if (result.kind === "file") await this.cache.recordFile(key, "mp4");
    else {
      // A timeout or an ffmpeg error counts as an attempt; the file is tried again later and given up on after a few.
      if (await sourceUnchanged(fullPath, file)) await recordOfflineFailure(key);
      if (result.kind === "failed") console.error(`grabberX: no copy of ${file.id} for a phone: ${result.reason}`);
      return;
    }
    await clearOfflineFailure(key);
  }
}

export const getCopyMaker = (): CopyMaker => globalSingleton("offline.copy-maker", () => new CopyMaker());

import { formatScaled } from "./format";
import type { JobSpec, RunProgress } from "./spec";

const SPEED_WINDOW_MS = 15_000;
/** Below these, a rate is mostly noise and an ETA would swing wildly. */
const MIN_ETA_ELAPSED_MS = 5_000;
const MIN_ETA_ITEMS = 3;
const MAX_ETA_SECONDS = 100 * 3600;
/** A reading of a `.part` file is at most one poll late; a finished name older than this cannot race one any more. */
const FINISHED_KEPT_MS = 10_000;

type FileKind = "saved" | "skipped";

interface Sample {
  at: number;
  bytes: number;
  /** "part" is growth of an unfinished file: it counts towards speed, not towards finished files. */
  kind: FileKind | "part";
  /** The file finished a post not seen before. The totals sites report count posts, so the ETA paces by these. */
  newPost: boolean;
  /** Seconds since the previous finished file: the time this file took, as far as anyone can tell. */
  seconds: number;
}

type Pace = Record<FileKind, { seconds: number; posts: number }>;

interface FinishedFile {
  /** Its file name, matching the one passed to `recordPart` while it downloaded. */
  key?: string;
  /** The post it belongs to (`postIdOf`); a file without one counts as a post of its own. */
  post?: string;
}

const emptyPace = (): Pace => ({ saved: { seconds: 0, posts: 0 }, skipped: { seconds: 0, posts: 0 } });

/**
 * Speed and ETA of one run, all gallery-dl workers together. The window slides with the clock, so speed
 * falls to zero by itself during a rate-limit wait.
 */
export class ProgressTracker {
  private samples: Sample[] = [];
  private bytes = 0;
  private total: number | undefined;
  private lastFileAt: number;
  private readonly runPace = emptyPace();
  /** Size of each unfinished file already accounted for, by file name, so its completion adds only the rest. */
  private partBytes = new Map<string, number>();
  /** Of those, the bytes this run downloaded (not found on disk at the start). Dropped if the file never finishes. */
  private partCounted = new Map<string, number>();
  /** A size read just before the rename can arrive after the file finished; it must not count again. */
  private finished = new Map<string, number>();
  /** Every post of the run: one with images and a video shows up in both passes and must count once. */
  private posts = new Set<string>();
  private postlessFiles = 0;

  constructor(private readonly startedAt: number) {
    this.lastFileAt = startedAt;
  }

  record(at: number, bytes: number, file: FinishedFile = {}): void {
    let counted = 0;
    if (file.key !== undefined) {
      counted = this.partBytes.get(file.key) ?? 0;
      this.partBytes.delete(file.key);
      this.partCounted.delete(file.key);
      this.finished.set(file.key, at);
    }
    this.finishFile(at, Math.max(0, bytes - counted), "saved", file.post);
  }

  recordSkip(at: number, post?: string): void {
    this.finishFile(at, 0, "skipped", post);
  }

  /** A `.part` file already on disk when watching starts: only its later growth was downloaded now. */
  seedPart(key: string, size: number): void {
    if (this.finished.has(key)) return;
    this.partBytes.set(key, Math.max(size, this.partBytes.get(key) ?? 0));
  }

  recordPart(at: number, key: string, size: number): void {
    if (this.finished.has(key)) return;
    const counted = this.partBytes.get(key) ?? 0;
    if (size <= counted) return;
    const growth = size - counted;
    this.partBytes.set(key, size);
    this.partCounted.set(key, (this.partCounted.get(key) ?? 0) + growth);
    this.add({ at, bytes: growth, kind: "part", newPost: false, seconds: 0 });
  }

  setTotal(total: number): void {
    if (Number.isFinite(total) && total > 0) this.total = Math.floor(total);
  }

  snapshot(now: number): RunProgress {
    const cutoff = now - SPEED_WINDOW_MS;
    while (this.samples.length > 0 && this.samples[0]!.at < cutoff) this.samples.shift();
    for (const [key, at] of this.finished) {
      if (now - at > FINISHED_KEPT_MS) this.finished.delete(key);
    }

    let windowBytes = 0;
    let windowFiles = 0;
    const windowPace = emptyPace();
    for (const sample of this.samples) {
      windowBytes += sample.bytes;
      if (sample.kind === "part") continue;
      windowFiles += 1;
      windowPace[sample.kind].seconds += sample.seconds;
      if (sample.newPost) windowPace[sample.kind].posts += 1;
    }
    // Until a full window has passed, divide by the time actually elapsed, or the first seconds read slow.
    const span = Math.min(SPEED_WINDOW_MS, now - this.startedAt);
    const perSecond = (amount: number) => (span >= 1000 ? amount / (span / 1000) : 0);

    const progress: RunProgress = {
      bytes: this.bytes,
      bytesPerSec: Math.round(perSecond(windowBytes)),
      itemsPerSec: Math.round(perSecond(windowFiles) * 100) / 100,
    };
    if (this.total !== undefined) {
      const done = this.posts.size + this.postlessFiles;
      progress.total = this.total;
      progress.processed = done;
      const eta = this.estimate(this.total - done, done, windowPace, now);
      if (eta !== undefined) progress.etaSeconds = eta;
    }
    return progress;
  }

  /**
   * The closing numbers: the run's average speed. A cleanly `completed` run takes the posts it saw as the total,
   * since the probed `media_count` also counts deleted and hidden posts and would leave the meter short of 100%.
   */
  finish(now: number, options: { completed?: boolean } = {}): RunProgress {
    // Bytes of files that never finished (stopped, failed, swept) were downloaded but not kept.
    let unsaved = 0;
    for (const bytes of this.partCounted.values()) unsaved += bytes;
    this.partCounted.clear();
    this.bytes = Math.max(0, this.bytes - unsaved);

    const closing: RunProgress = {
      ...this.snapshot(now),
      bytesPerSec: Math.round(this.bytes / Math.max(1, (now - this.startedAt) / 1000)),
      itemsPerSec: 0,
      etaSeconds: undefined,
      done: true,
    };
    if (options.completed && closing.total !== undefined) {
      if (closing.processed) closing.total = closing.processed;
      else {
        delete closing.total;
        delete closing.processed;
      }
    }
    return closing;
  }

  /**
   * Seconds left. An update saves new posts first and then skips old ones, a resumed run the reverse, so the
   * posts left are split by the run's saved-to-skipped ratio and each share is timed by its own kind.
   */
  private estimate(remaining: number, done: number, windowPace: Pace, now: number): number | undefined {
    if (remaining <= 0 || done < MIN_ETA_ITEMS || now - this.startedAt < MIN_ETA_ELAPSED_MS) return undefined;
    const counted = this.runPace.saved.posts + this.runPace.skipped.posts;
    if (counted === 0) return undefined;
    let eta = 0;
    for (const kind of ["saved", "skipped"] as const) {
      const share = this.runPace[kind].posts / counted;
      if (share === 0) continue;
      const pace = windowPace[kind].posts > 0 ? windowPace[kind] : this.runPace[kind];
      eta += remaining * share * (pace.seconds / pace.posts);
    }
    if (!Number.isFinite(eta) || eta > MAX_ETA_SECONDS) return undefined;
    return Math.max(1, Math.ceil(eta));
  }

  private finishFile(at: number, bytes: number, kind: FileKind, post: string | undefined): void {
    const seconds = Math.max(0, (at - this.lastFileAt) / 1000);
    this.lastFileAt = Math.max(this.lastFileAt, at);
    const newPost = post === undefined || !this.posts.has(post);
    if (post === undefined) this.postlessFiles += 1;
    else this.posts.add(post);
    this.runPace[kind].seconds += seconds;
    if (newPost) this.runPace[kind].posts += 1;
    this.add({ at, bytes, kind, newPost, seconds });
  }

  private add(sample: Sample): void {
    this.bytes += sample.bytes;
    this.samples.push(sample);
  }
}

/** Fraction 0..1 for the bar, never 1 while the run is live: the total is an estimate, not a promise. */
export function progressFraction(progress: RunProgress | undefined, finished: boolean): number | null {
  if (!progress?.total || progress.processed === undefined) return null;
  return Math.min(finished ? 1 : 0.99, progress.processed / progress.total);
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec < 1) return "0 B/s";
  const units = ["B/s", "KB/s", "MB/s", "GB/s"];
  return formatScaled(bytesPerSec, units, (value, unit) => (unit === 0 || value >= 100 ? 0 : 1));
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < 60) return "under a minute";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `about ${minutes} min`;
  return `about ${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

/**
 * Sites whose profile count of media posts matches what a run finds. Instagram's doesn't (129 reported,
 * 91 in the feed), so its bar would end at 70%. Stories are no part of any count.
 */
const TOTAL_SITES: ReadonlySet<JobSpec["site"]> = new Set(["x", "tiktok"]);

export function totalEligible(spec: JobSpec): boolean {
  const { site, postId, media, dateFrom, dateTo, advanced } = spec;
  if (!TOTAL_SITES.has(site) || spec.content !== undefined || postId || media !== "all" || dateFrom || dateTo || !advanced.replies) return false;
  const { range, abortAfterSkipped, sincePostId, sinceTime, filesizeMin, filesizeMax } = advanced;
  return !(range || abortAfterSkipped || sincePostId || sinceTime || filesizeMin || filesizeMax);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * gallery-dl `-j` prints `[[type, {metadata}], ...]`; X's `user.media_count` counts posts with media, not files. TikTok's
 * count of the author's videos counts photo posts too.
 */
export function parseProbeTotal(output: string): number | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  for (const entry of parsed) {
    const meta = Array.isArray(entry) ? entry.find(isRecord) : undefined;
    for (const [owner, field] of [[meta?.user, "media_count"], [meta?.author, "media_count"], [meta?.authorStats, "videoCount"]] as const) {
      const count = isRecord(owner) ? owner[field] : undefined;
      if (typeof count === "number" && Number.isFinite(count) && count > 0) return Math.floor(count);
    }
  }
  return undefined;
}

/** The post of a file, from gallery-dl's default names: `{tweet_id}_{n}`, `{post_id}_{media_id}`, `{post_id}`, or TikTok's `{post_id}_{n} {title}`. */
export function postIdOf(path: string): string | undefined {
  const name = path.split(/[\\/]/).pop() ?? "";
  return (/^(\d+)(?:_\d+)?\.[A-Za-z0-9]+$/.exec(name) ?? /^(\d{19})(?:_\d{1,3})? /.exec(name))?.[1];
}

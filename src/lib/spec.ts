import type { z } from "zod";
import type { ScheduleSettings } from "@/lib/schedule";
import type { advancedSchema } from "@/lib/spec-schema";

export type SiteId = "x" | "instagram" | "bluesky" | "pixiv" | "reddit" | "url";
export type Media = "images" | "videos" | "all";
export type CookieBrowser = "firefox" | "chrome" | "edge" | "none";

export type Layout =
  | { kind: "byType" }
  | { kind: "byTypeYear" }
  | { kind: "byMonth" }
  | { kind: "flat" }
  | { kind: "custom"; template: string[] };

/** The schema is the definition, so a setting cannot exist in the type and be refused at the door. */
export type Advanced = z.output<typeof advancedSchema>;

export interface JobSpec {
  site: SiteId;
  /** Normalized handle, or the full URL when site is "url". */
  account: string;
  /** X status id when downloading a single post instead of the whole account. */
  postId?: string;
  /** Overrides the <acct> folder name (reserved names, renames). */
  folder?: string;
  media: Media;
  /** ISO yyyy-mm-dd */
  dateFrom?: string;
  dateTo?: string;
  layout: Layout;
  /** "Preview files": runs gallery-dl --simulate. */
  simulate: boolean;
  advanced: Advanced;
}

export interface Step {
  label: "images" | "videos" | "all";
  argv: string[];
  /** Parallel downloads: one argv per worker, each taking every Nth file. `argv` stays the single-process form. */
  workers?: string[][];
}

export interface Settings {
  galleryDlPath: string;
  mediaRoot: string;
  cookies: { browser: CookieBrowser; profile?: string };
  defaultMedia: Media;
  defaultLayout: Layout;
  historyRetention: number;
  /** Global run concurrency, 1 to 3. */
  concurrency: number;
  /** Automatic updates: off by default. */
  schedule: ScheduleSettings;
  /** Account folders the scheduler skips; everything else runs. */
  pausedAccounts: string[];
  /** Desktop app: closing the window hides it in the tray, so scheduled runs and updates keep working. */
  closeToTray: boolean;
  /** Library: a post with several files is one tile. */
  groupPosts: boolean;
}

export type RunStatus =
  | "queued"
  | "running"
  | "stopping"
  | "done"
  | "failed"
  | "stopped"
  | "interrupted";

export type ErrorKind =
  | "auth"
  | "notFound"
  | "rateLimit"
  | "diskFull"
  | "binaryMissing"
  | "unknown";

export interface Counts {
  saved: number;
  skipped: number;
  failed: number;
}

/** Live speed and estimates, computed by the queue from the files that finished. All of the run, not one worker. */
export interface RunProgress {
  /** Bytes downloaded so far, including the growth of files still downloading. */
  bytes: number;
  bytesPerSec: number;
  /** Finished files (saved or skipped) per second, over the recent window. */
  itemsPerSec: number;
  /** Posts with media in the whole account; only where the site reports a count up front (see progress.ts). */
  total?: number;
  /** Posts finished (saved or skipped), set together with `total`. A file whose post is unknown counts as one. */
  processed?: number;
  etaSeconds?: number;
  /** Set on the closing numbers: `bytesPerSec` is then the run average. */
  done?: true;
}

export interface Run {
  /** Time-sortable, e.g. 2026-11-11T09-14-02_username */
  id: string;
  spec: JobSpec;
  steps: Step[];
  status: RunStatus;
  stepIndex: number;
  counts: Counts;
  /** True when the scheduler started it, so History can tell it from a manual run. */
  scheduled?: boolean;
  /** True when a paired phone started it, so mobile Stop only affects remote runs. */
  remote?: boolean;
  startedAt?: string;
  endedAt?: string;
  exitCode?: number;
  errorKind?: ErrorKind;
  /** The run found the account gone and paused its updates. */
  pausedAccount?: boolean;
  progress?: RunProgress;
  /** Highest stored post id in archive.sqlite3 when this run finished done (cutoff-capable sites). */
  newestPostId?: string;
}

/** What the parser and the runner emit while a run is live. */
export type RunEvent =
  | { t: "status"; status: RunStatus; stepIndex: number }
  | { t: "file"; kind: "saved" | "skipped"; path: string }
  | { t: "log"; level: "info" | "warning" | "error"; line: string }
  | { t: "wait"; reason: "rateLimit"; seconds: number; attempt: number; of: number }
  | { t: "counts"; saved: number; skipped: number; failed: number }
  | { t: "progress"; progress: RunProgress };

/** Events sent over SSE: a RunEvent, or the run snapshot sent first on connect. */
export type StreamEvent = RunEvent | { t: "run"; run: Run };

export interface AccountStats {
  images: number;
  videos: number;
  bytes: number;
}

export type DetectedLayout = "byType" | "byTypeYear" | "byMonth" | "flat" | "unknown";

export interface LibraryEntry {
  folder: string;
  lastRunAt?: string;
  layout: DetectedLayout;
  /** True when the account's latest full run finished cleanly with no active run in flight. */
  upToDate?: boolean;
  /** Site from the account's latest run history (absent for imported folders with no runs yet). */
  site?: SiteId;
  /** Status of the latest non-preview run for this folder, when known. */
  lastRunStatus?: RunStatus;
  /** True when the latest non-preview run failed or recorded file failures. */
  lastRunFailed?: boolean;
  /** True when the account exists only on Google Drive (no local folder or archive.sqlite3). */
  remote?: boolean;
}

export type AccountHint =
  | { kind: "empty" }
  | { kind: "invalid"; message: string }
  | { kind: "reserved"; folder: string }
  | {
      kind: "exists";
      folder: string;
      files: number;
      bytes: number;
      lastRunAt?: string;
      layout: DetectedLayout;
      /** What a new run into this folder will use (DESIGN §5.4). */
      resolvedLayout: Layout;
    }
  | { kind: "new"; folder: string; resolvedLayout: Layout }
  | { kind: "active"; runId: string; resolvedLayout: Layout };

export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

/**
 * Apart from `DEFAULT_ADVANCED`, whose type comes from the schema that needs these. gallery-dl's own default for
 * replies is on; keeping it means a default run matches the commands in AGENTS.md.
 */
export const X_DEFAULTS = { retweets: false, replies: true };

export const DEFAULT_ADVANCED: Advanced = {
  imageSize: "orig",
  ...X_DEFAULTS,
  writeMetadata: false,
  noSkip: false,
  cookies: { browser: "firefox" },
};

export function createDefaultSpec(
  settings: Pick<Settings, "defaultMedia" | "cookies"> & Partial<Pick<Settings, "defaultLayout">>,
): JobSpec {
  return {
    site: "x",
    account: "",
    media: settings.defaultMedia,
    layout: { kind: "byType" },
    simulate: false,
    advanced: { ...DEFAULT_ADVANCED, cookies: { ...settings.cookies } },
  };
}

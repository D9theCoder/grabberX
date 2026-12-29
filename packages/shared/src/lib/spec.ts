import type { z } from "zod";
import type { ScheduleSettings } from "./schedule";
import type { advancedSchema, jobSpecSchema } from "./spec-schema";

export const SITE_IDS = ["x", "instagram", "tiktok", "bluesky", "pixiv", "reddit", "url"] as const;
export type SiteId = (typeof SITE_IDS)[number];

/** What a download takes from an account, in the order they are downloaded: stories first, since they go away. */
export const CONTENT = ["stories", "posts", "highlights"] as const;
export type Content = (typeof CONTENT)[number];
export type StoryKind = Exclude<Content, "posts">;

/** The schemas are the definitions, so a setting cannot exist in a type and be refused at the door. */
export type JobSpec = z.output<typeof jobSpecSchema>;
export type Advanced = z.output<typeof advancedSchema>;
export type Media = JobSpec["media"];
export type Layout = JobSpec["layout"];
export type CookieBrowser = Advanced["cookies"]["browser"];

export interface Step {
  label: "images" | "videos" | "all" | StoryKind;
  argv: string[];
  /** Parallel downloads: one argv per worker, each taking every Nth file. `argv` stays the single-process form. */
  workers?: string[][];
}

export const STORY_UPDATES = ["account", "always", "never"] as const;
export type StoryUpdates = (typeof STORY_UPDATES)[number];

export interface Settings {
  galleryDlPath: string;
  mediaRoot: string;
  cookies: Advanced["cookies"];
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
  /** Downloads note down each post's text and link, so it can be found and shown. */
  saveCaptions: boolean;
  /** Automatic updates ask an account that rarely posts less often. */
  skipQuietAccounts: boolean;
  /** Whether updates take stories: as each account was downloaded, always, or never. */
  storyUpdates: StoryUpdates;
  /** Moves an account's folder to the Recycle Bin once its last photo or video is deleted in the app. */
  removeEmptyAccounts: boolean;
  /** The number of an X List that holds the user's accounts, so a check can ask for all of them at once; empty is off. */
  xList: string;
  /** Room for thumbnails, in MB. */
  thumbCacheMB: number;
  /** New downloads wait while the library's disk has less than this many GB free; 0 is off. */
  minFreeGB: number;
}

export type RunStatus = "queued" | "running" | "stopping" | "done" | "failed" | "stopped" | "interrupted";
export type ErrorKind = "auth" | "notFound" | "rateLimit" | "diskFull" | "binaryMissing" | "unsupported" | "browserCheck" | "otherAccount" | "unknown";
/**
 * What a whole-account run that got nothing learned about the account itself: its posts are protected, its handle
 * wasn't found (renamed or deleted), the site says it is suspended or taken down, or its handle is another account's now.
 */
export type AccountProblem = "private" | "missing" | "suspended" | "reused";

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
  /** True when a phone downloaded it by itself and sent the files over later. */
  phone?: boolean;
  startedAt?: string;
  endedAt?: string;
  exitCode?: number;
  errorKind?: ErrorKind;
  /**
   * Why its stories or highlights couldn't be read, on a run that took the posts too. The run itself is judged by the
   * posts, so a sign-in that ran out never keeps an account from being up to date.
   */
  storyError?: ErrorKind;
  /** The run found the account gone and paused its updates. */
  pausedAccount?: boolean;
  /** Set only on a whole-account run that saved and skipped nothing. */
  accountProblem?: AccountProblem;
  progress?: RunProgress;
  /**
   * Nothing the run was to take is missing up to this post (cutoff-capable sites, a run that finished done): the highest
   * id in archive.sqlite3 then, or on TikTok the newest one its list had, which may be of a kind the run left out.
   */
  newestPostId?: string;
  /** The run failed at some posts only, which are noted down to be tried again. It saw all others, as one that is done. */
  sawAll?: true;
  /**
   * When another account's folder was renamed to this run's folder name, after the folder this run belonged to
   * was deleted. The run stays in History but no longer speaks for the folder: Update must not build the old
   * account's spec for the new one.
   */
  folderRetired?: string;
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

/** Why an account's updates aren't working, most specific first (see account-health.ts). */
export type AccountHealth = AccountProblem | "signIn" | "limited" | "failed" | "storySignIn";

export interface LibraryEntry {
  folder: string;
  lastRunAt?: string;
  layout: DetectedLayout;
  /** True when the account's latest full run finished cleanly with no active run in flight. */
  upToDate?: boolean;
  /** Site from the account's latest run history (absent for imported folders with no runs yet). */
  site?: SiteId;
  /** The account's name on its site, where the runs or the files say it. */
  account?: string;
  /** Present when this folder holds runs or archive entries from more than one site (primary/oldest site first). */
  mixedSites?: SiteId[];
  /** Status of the latest non-preview run for this folder, when known. */
  lastRunStatus?: RunStatus;
  /** True when the latest non-preview run failed or recorded file failures. */
  lastRunFailed?: boolean;
  /** What is wrong with the account, from the latest non-preview run; absent when nothing is. */
  health?: AccountHealth;
  /** True when the account exists only on Google Drive (no local folder or archive.sqlite3). */
  remote?: boolean;
  /** Holds only files the user added, with no account behind it (ADR-45): there is nothing to update. */
  ownFiles?: boolean;
  /** Nothing says which account its posts are from, so it has no updates until the user does (Set account). */
  needsAccount?: boolean;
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
      /** Set when the default folder belonged to another site and this run was routed to a site-suffixed folder instead. */
      collidedWith?: { folder: string; site: SiteId };
    }
  | {
      kind: "new";
      folder: string;
      resolvedLayout: Layout;
      /** Set when the default folder belonged to another site and this run was routed to a site-suffixed folder instead. */
      collidedWith?: { folder: string; site: SiteId };
    }
  | { kind: "active"; runId: string; resolvedLayout: Layout };

export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

/** Separate because the schema needs them. A default run keeps gallery-dl's replies on, as AGENTS.md's commands do. */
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
  const advanced = { ...DEFAULT_ADVANCED, cookies: { ...settings.cookies } };
  return { site: "x", account: "", media: settings.defaultMedia, layout: { kind: "byType" }, simulate: false, advanced };
}

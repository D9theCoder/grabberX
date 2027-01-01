"use server";

import { mkdir } from "node:fs/promises";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { SITE_IDS } from "@grabberx/shared/lib/spec";
import type { AccountHint, ActionResult, JobSpec, Settings, SiteId } from "@grabberx/shared/lib/spec";
import { attempt, refuse, succeed } from "@/app/attempt";
import { classifyCookieCheck } from "@/lib/cookie-check";
import type { CookieCheckKind } from "@/lib/cookie-check";
import { siteDef, validateAccount } from "@grabberx/shared/lib/sites";
import { lastLine, runGalleryDl } from "@/server/gallery-dl";
import { forgetWalks } from "@/server/gallery-media";
import { forgetAccountStats, getAccountHint } from "@/server/library";
import { FolderBusyError } from "@/server/folder-claims";
import { clearHistory, deleteFromHistory } from "@/server/history";
import { runQueue } from "@/server/run-queue";
import { pruneThumbCache } from "@/server/thumbs";
import { prepareRunAgain, retryFailedRuns } from "@/server/run-commands";
import { unopened } from "@grabberx/shared/lib/open-link";
import type { OpenedLink } from "@grabberx/shared/lib/open-link";
import { openLinkOnce } from "@/server/open-link";
import { accountHintInput, prepareNewRunSpec } from "@/server/run-request";
import { refreshScheduler } from "@/server/scheduler";
import { setAccountPaused, updatePausedAccounts } from "@/server/settings-commands";
import { getSettings, isValidRunId, saveSettings } from "@/server/store";
import type { ClearedHistory } from "@/server/store";

const VERSION_TIMEOUT_MS = 8000;
const UPDATE_CHECK_TIMEOUT_MS = 30_000;
const UPDATE_TIMEOUT_MS = 180_000;
const COOKIE_CHECK_TIMEOUT_MS = 20_000;

/** The probe account does not have to exist: a signed-out session fails before any lookup. */
const PROBE_ACCOUNT = "example_user";

const RUN_NOT_STARTED = "The run couldn't be started.";
const NO_SUCH_RUN = "That run doesn't exist.";
const BAD_SETTINGS = "Those settings aren't valid.";

/** Our validation messages are safe to show; fs errors mention paths and get a plain line. */
function settingsError(error: unknown): string {
  if (error instanceof Error && !("code" in error)) return error.message;
  return "Those settings couldn't be saved.";
}

function revalidate(...paths: string[]): void {
  for (const path of paths) revalidatePath(path);
}

/** Reads the library from disk again and redraws the open page, for F5 and the page menu. */
export async function refreshLibrary(): Promise<void> {
  forgetWalks();
  forgetAccountStats();
  revalidatePath("/", "layout");
}

export async function startRun(input: unknown): Promise<ActionResult<{ runId: string; position: number }>> {
  return attempt(RUN_NOT_STARTED, async () => {
    const prepared = await prepareNewRunSpec(input);
    return prepared.ok ? queueRun(prepared.spec) : refuse(prepared.error);
  });
}

async function queueRun(spec: JobSpec): Promise<ActionResult<{ runId: string; position: number }>> {
  return attempt(
    RUN_NOT_STARTED,
    async () => {
      const run = await runQueue.enqueue(spec);
      revalidate("/history", "/library");
      return succeed({ runId: run.id, position: runQueue.queuePosition(run.id) });
    },
    (error) => (error instanceof FolderBusyError ? error.message : RUN_NOT_STARTED),
  );
}

export async function stopRun(id: string): Promise<ActionResult<null>> {
  if (typeof id !== "string" || !isValidRunId(id)) return refuse(NO_SUCH_RUN);
  return attempt("The run couldn't be stopped.", async () => {
    if (!(await runQueue.stop(id))) return refuse("That run is no longer active.");
    revalidate("/history");
    return succeed(null);
  });
}

export async function clearQueuedRuns(): Promise<ActionResult<{ cleared: number }>> {
  return attempt("The queue couldn't be cleared.", async () => {
    const cleared = await runQueue.clearQueued();
    if (cleared > 0) revalidate("/history");
    return succeed({ cleared });
  });
}

export async function stopAllRuns(): Promise<ActionResult<{ stopped: number }>> {
  return attempt("The active runs couldn't be stopped.", async () => {
    const stopped = await runQueue.stopAll();
    if (stopped > 0) revalidate("/history");
    return succeed({ stopped });
  });
}

export async function deleteRunAction(id: string): Promise<ActionResult<null>> {
  if (typeof id !== "string" || !isValidRunId(id)) return refuse(NO_SUCH_RUN);
  return attempt("The run couldn't be deleted.", async () => {
    if (!(await deleteFromHistory(id))) return refuse("That run can't be deleted right now.");
    revalidate("/history", "/library");
    return succeed(null);
  });
}

export async function clearHistoryAction(): Promise<ActionResult<ClearedHistory>> {
  return attempt("History couldn't be cleared.", async () => {
    const cleared = await clearHistory();
    revalidate("/history", "/library");
    return succeed(cleared);
  });
}

export async function saveSettingsAction(patch: unknown): Promise<ActionResult<Settings>> {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) return refuse(BAD_SETTINGS);
  return attempt(
    "Those settings couldn't be saved.",
    async () => {
      const settings = await saveSettings(patch as Partial<Settings>);
      await runQueue.resume().catch((error: unknown) => {
        console.error("grabberX: could not start queued runs after saving the settings.", error);
      });
      if ("thumbCacheMB" in patch) void pruneThumbCache().catch(() => {});
      revalidate("/", "/library", "/settings");
      return succeed(settings);
    },
    settingsError,
  );
}

/**
 * Runs the saved gallery-dl with `--version`. It takes no path: a server action anyone could call with any path would
 * run any program on this PC.
 */
export async function checkGalleryDl(): Promise<ActionResult<{ version: string }>> {
  const settings = await getSettings().catch(() => undefined);
  const exe = settings?.galleryDlPath ?? "";
  if (exe === "") return refuse("Enter the path to gallery-dl.");

  // spawn can throw at once for some paths, which the runner leaves to its caller.
  const result = await runGalleryDl(exe, ["--version"], VERSION_TIMEOUT_MS).catch(() => null);
  if (!result || result.spawnError === "ENOENT") return refuse(`gallery-dl wasn't found at ${exe}.`);
  if (result.spawnError) return refuse(`gallery-dl couldn't be started at ${exe}.`);
  if (result.timedOut) return refuse(`gallery-dl didn't answer at ${exe}.`);
  if (result.code !== 0) return refuse(`gallery-dl at ${exe} didn't answer.`);
  return succeed({ version: lastLine(result.output) || "unknown" });
}

const cookieCheckInput = z.object({
  site: z.enum(SITE_IDS).optional(),
  account: z.string().optional(),
  // The browser this run will use, which Advanced can set apart from Settings.
  cookies: z
    .object({ browser: z.enum(["firefox", "chrome", "edge", "none"]), profile: z.string().max(200).optional() })
    .optional(),
});

/**
 * A cheap, read-only probe: one simulated file against the account's page. gallery-dl has to read
 * the browser cookies and authenticate before it lists anything, so its exit code and the lines it
 * printed say whether the session works. Nothing blocks the run; the answer is only a hint.
 */
export async function checkCookies(input?: unknown): Promise<ActionResult<{ kind: CookieCheckKind }>> {
  const parsed = cookieCheckInput.safeParse(input ?? {});
  if (!parsed.success) return refuse("The cookie check couldn't start. Try again.");
  const settings = await getSettings().catch(() => undefined);
  if (!settings) return refuse("Those settings couldn't be read.");
  const cookies = parsed.data.cookies ?? settings.cookies;
  if (cookies.browser === "none") return succeed({ kind: "skipped" });

  const site: SiteId = parsed.data.site ?? "x";
  const accountInput = parsed.data.account?.trim() ?? "";
  const validated = accountInput ? validateAccount(site, accountInput) : null;
  // Without it TikTok lists the whole profile first.
  const first = site === "tiktok" ? ["-o", "extractor.tiktok.tiktok-range=1"] : [];
  const probeUrl = validated?.ok ? siteDef(site).urlFor(validated.account) : `https://x.com/${PROBE_ACCOUNT}/media`;
  const profile = cookies.profile?.trim();
  const browser = profile ? `${cookies.browser}:${profile}` : cookies.browser;
  const result = await runGalleryDl(
    settings.galleryDlPath,
    ["--simulate", "--range", "1", ...first, "--no-colors", "--cookies-from-browser", browser, probeUrl],
    COOKIE_CHECK_TIMEOUT_MS,
  );
  // The output can name the user's profile path, so only the classification leaves this function.
  return succeed({ kind: classifyCookieCheck(result) });
}

export async function accountHint(input: unknown): Promise<AccountHint> {
  const parsed = accountHintInput.safeParse(input);
  if (!parsed.success) return { kind: "empty" };
  try {
    return await getAccountHint({ site: parsed.data.site, account: parsed.data.account, folder: parsed.data.folder });
  } catch (error) {
    console.error("grabberX: could not inspect the account.", error);
    return { kind: "empty" };
  }
}

/** Asks the site what a share link is of, or whose a post is (`unopened`), for the form that holds it. */
export async function openLinkAction(url: unknown): Promise<OpenedLink> {
  const asked = typeof url === "string" && url.length <= 2048 ? unopened(url) : null;
  return asked ? openLinkOnce(asked.url) : { ok: false, reason: "gone" };
}

export async function runAgain(
  id: string,
  options?: { freshCutoff?: boolean },
): Promise<ActionResult<{ runId: string; position: number }>> {
  const prepared = await prepareRunAgain(id, options);
  return prepared.ok ? queueRun(prepared.spec) : refuse(prepared.error);
}

/**
 * Re-queues unique accounts from failed runs (either the specified run IDs, or the latest failed run
 * per account across history). Skips accounts that are already queued or running.
 */
export async function retryFailedRunsAction(runIds?: string[]): Promise<ActionResult<{ started: number; skipped: number }>> {
  return attempt("Failed runs couldn't be retried.", async () => {
    const result = await retryFailedRuns(runIds);
    if (!result) return refuse("There are no failed runs to retry.");
    if (result.started > 0) revalidate("/history");
    return succeed(result);
  });
}

const setupInput = z.object({
  mediaRoot: z.string().trim().min(1, "Choose a folder for your downloads."),
  browser: z.enum(["firefox", "chrome", "edge", "none"], "Pick a browser."),
});

/** The first-run screen: creates the library folder and writes the first settings file. */
export async function completeSetup(input: unknown): Promise<ActionResult<Settings>> {
  const parsed = setupInput.safeParse(input);
  if (!parsed.success) return refuse(parsed.error.issues[0]?.message ?? BAD_SETTINGS);
  return attempt(
    "The setup couldn't be finished.",
    async () => {
      await mkdir(parsed.data.mediaRoot, { recursive: true });
      const settings = await saveSettings({ mediaRoot: parsed.data.mediaRoot, cookies: { browser: parsed.data.browser } });
      revalidatePath("/", "layout");
      return succeed(settings);
    },
    settingsError,
  );
}

/** What went wrong with a gallery-dl call that didn't get as far as an exit code, or null. */
function runProblem(result: Awaited<ReturnType<typeof runGalleryDl>>, exe: string, timeout: string): string | null {
  if (result.spawnError) return `gallery-dl wasn't found at ${exe}.`;
  return result.timedOut ? timeout : null;
}

export async function checkGalleryDlUpdate(): Promise<ActionResult<{ upToDate: boolean; message: string }>> {
  const settings = await getSettings();
  const result = await runGalleryDl(settings.galleryDlPath, ["--update-check"], UPDATE_CHECK_TIMEOUT_MS);
  const problem = runProblem(result, settings.galleryDlPath, "The update check timed out. Check your connection.");
  if (problem) return refuse(problem);
  const message = lastLine(result.output);
  if (result.code !== 0 && message === "") return refuse("The update check failed.");
  return succeed({ upToDate: /up to date/i.test(message), message });
}

export async function updateGalleryDl(): Promise<ActionResult<{ version: string }>> {
  if (runQueue.list().length > 0) return refuse("A download is running. Update gallery-dl when it has finished.");
  const settings = await getSettings();
  const result = await runGalleryDl(settings.galleryDlPath, ["--update"], UPDATE_TIMEOUT_MS);
  const problem = runProblem(result, settings.galleryDlPath, "The update timed out. Check your connection.");
  if (problem) return refuse(problem);
  if (result.code !== 0) return refuse(lastLine(result.output) || "The update failed.");
  const version = await checkGalleryDl();
  revalidate("/settings");
  return version;
}

const scheduleInput = z.object({
  enabled: z.boolean(),
  frequency: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("daily"),
      time: z.string().trim().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, "Enter a time like 03:00."),
    }),
    z.object({
      kind: z.literal("everyHours"),
      hours: z.number().int("Enter whole hours.").min(1, "Run at least every hour.").max(168, "Run at most every 168 hours."),
    }),
  ]),
});

export async function saveScheduleAction(input: unknown): Promise<ActionResult<Settings>> {
  const parsed = scheduleInput.safeParse(input);
  if (!parsed.success) return refuse(parsed.error.issues[0]?.message ?? BAD_SETTINGS);
  return attempt(
    "The automatic updates couldn't be saved.",
    async () => {
      const settings = await saveSettings({ schedule: parsed.data });
      // A changed schedule takes effect at once instead of after the next heartbeat.
      await refreshScheduler().catch((error: unknown) => {
        console.error("grabberX: could not re-plan the automatic updates.", error);
      });
      revalidate("/settings", "/library");
      return succeed(settings);
    },
    settingsError,
  );
}

export async function pausedAccountList(): Promise<string[]> {
  const settings = await getSettings().catch(() => undefined);
  return settings?.pausedAccounts ?? [];
}

const pauseInput = z.object({
  folder: z.string().trim().min(1, "That account isn't in the library."),
  paused: z.boolean(),
});

const pauseManyInput = z.strictObject({ folders: z.array(z.string().min(1).max(64)).max(100_000), paused: z.boolean() });

/** The same for several accounts in one write. Returns the whole pause list. */
export async function setAccountsPausedAction(input: unknown): Promise<ActionResult<string[]>> {
  const parsed = pauseManyInput.safeParse(input);
  if (!parsed.success) return refuse("Those accounts aren't in the library.");
  const { folders, paused } = parsed.data;
  const keys = new Set(folders.map((folder) => folder.toLowerCase()));
  return attempt(
    "The pause for those accounts couldn't be changed.",
    async () => {
      const list = await updatePausedAccounts((current) => {
        const others = current.filter((name) => !keys.has(name.toLowerCase()));
        return paused ? [...others, ...folders] : others;
      });
      revalidatePath("/library");
      return succeed(list);
    },
    settingsError,
  );
}

/** Pauses or resumes one account for automatic updates. Returns the whole pause list. */
export async function setAccountPausedAction(input: unknown): Promise<ActionResult<string[]>> {
  const parsed = pauseInput.safeParse(input);
  if (!parsed.success) return refuse(parsed.error.issues[0]?.message ?? "That account isn't in the library.");
  return attempt(
    "The pause for that account couldn't be changed.",
    async () => {
      const paused = await setAccountPaused(parsed.data.folder, parsed.data.paused);
      revalidatePath("/library");
      return succeed(paused);
    },
    settingsError,
  );
}

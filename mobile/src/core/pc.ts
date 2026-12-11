/** Downloads, runs and the PC's settings: what the phone asks the PC about them, and what it asks it to do. */
import { z } from "zod";
import type { PhoneAction, PhoneActionResult } from "@/lib/mobile-actions";
import type { MobileDownloadsResponse, MobileRunSummary } from "@/lib/mobile-downloads";
import type { OfflineSettings } from "@/lib/offline";
import { albumHref } from "@/lib/phone-routes";
import type { AccountHint, JobSpec, Settings, SiteId } from "@/lib/spec";
import { ApiError, authHeaders, errorFrom, postJson, request } from "./api";
import type { Fetch, Session } from "./api";
import { readPage } from "./page-data";
import type { PageData } from "./page-data";

const STATUS_TIMEOUT_MS = 8000;
/** A page reads every run record, and the first one after a start takes the PC a moment. */
const PAGE_TIMEOUT_MS = 20_000;
/** Starting a run, or updating every account, waits for the PC to look at the disk. */
const ACT_TIMEOUT_MS = 60_000;

const UNREADABLE = "This version of grabberX on the PC sent something this app couldn't read.";

async function getJson<T>(session: Session, path: string, timeoutMs: number, fetchImpl: Fetch): Promise<T> {
  return request(fetchImpl, `${session.baseUrl}${path}`, { headers: authHeaders(session) }, timeoutMs, async (response) => {
    if (!response.ok) throw await errorFrom(response);
    return (await response.json()) as T;
  });
}

async function post<T>(session: Session, path: string, body: unknown, fetchImpl: Fetch): Promise<T> {
  return request(fetchImpl, `${session.baseUrl}${path}`, postJson(session, JSON.stringify(body)), ACT_TIMEOUT_MS, async (response) => {
    if (!response.ok) throw await errorFrom(response);
    return (await response.json()) as T;
  });
}

/** The newest runs, and whether this phone may start one. */
export async function fetchDownloads(session: Session, fetchImpl: Fetch = fetch): Promise<MobileDownloadsResponse> {
  const body = await getJson<MobileDownloadsResponse>(session, "/m/api/downloads", STATUS_TIMEOUT_MS, fetchImpl);
  return { ok: true, canDownload: body.canDownload === true, runs: Array.isArray(body.runs) ? body.runs : [] };
}

export async function fetchHint(
  session: Session,
  query: { site: SiteId; account: string; folder?: string },
  fetchImpl: Fetch = fetch,
): Promise<AccountHint> {
  const params = new URLSearchParams({ site: query.site, account: query.account });
  if (query.folder) params.set("folder", query.folder);
  const body = await getJson<{ hint?: AccountHint }>(session, `/m/api/downloads/hint?${params.toString()}`, STATUS_TIMEOUT_MS, fetchImpl);
  if (!body.hint) throw new ApiError("refused", UNREADABLE);
  return body.hint;
}

export async function startRun(session: Session, spec: JobSpec, fetchImpl: Fetch = fetch): Promise<{ runId: string }> {
  const body = await post<{ ok?: boolean; runId?: string; error?: string }>(session, "/m/api/downloads", { mode: "run", spec }, fetchImpl);
  if (!body.ok || !body.runId) throw new ApiError("refused", body.error ?? "The download couldn't be started.");
  return { runId: body.runId };
}

/** Stops a run this phone started; needs only "Can start downloads". */
export async function stopOwnRun(session: Session, runId: string, fetchImpl: Fetch = fetch): Promise<void> {
  const body = await post<{ ok?: boolean; error?: string }>(session, "/m/api/downloads/stop", { runId }, fetchImpl);
  if (!body.ok) throw new ApiError("refused", body.error ?? "The run couldn't be stopped.");
}

export type ActionDone = Extract<PhoneActionResult, { ok: true }>;

/** Asks the PC to change something. Rejects with the PC's own reason when it won't. */
export async function act(session: Session, action: PhoneAction, fetchImpl: Fetch = fetch): Promise<ActionDone> {
  const body = await post<PhoneActionResult>(session, "/m/api/act", action, fetchImpl);
  if (!body.ok) throw new ApiError("refused", body.error);
  return body;
}

async function fetchPage(session: Session, path: string, keys: readonly string[], fetchImpl: Fetch): Promise<PageData> {
  const url = `${session.baseUrl}${path}${path.includes("?") ? "&" : "?"}_rsc`;
  return request(fetchImpl, url, { headers: { ...authHeaders(session), rsc: "1" } }, PAGE_TIMEOUT_MS, async (response) => {
    if (response.status === 401) throw await errorFrom(response);
    if (response.status === 404) return { kind: "missing" };
    if (!response.ok) return { kind: "unreadable" };
    return readPage(await response.text(), keys);
  });
}

const runSchema = z.looseObject({
  id: z.string(),
  account: z.string(),
  site: z.enum(["x", "instagram", "bluesky", "pixiv", "reddit", "url"]),
  media: z.enum(["images", "videos", "all"]),
  status: z.enum(["queued", "running", "stopping", "done", "failed", "stopped", "interrupted"]),
  stepIndex: z.number(),
  steps: z.number(),
  counts: z.looseObject({ saved: z.number(), skipped: z.number(), failed: z.number() }),
  position: z.number(),
  remote: z.boolean(),
});
const asRun = (value: z.infer<typeof runSchema>) => value as unknown as MobileRunSummary;

const historySchema = z.object({ runs: z.array(runSchema), total: z.number() });

export interface History {
  runs: MobileRunSummary[];
  /** How many the PC has; null when only the newest few could be read. */
  total: number | null;
}

/** Up to 300 runs from the History page, or the 20 the status route gives if the page can't be read. */
export async function fetchHistory(session: Session, fetchImpl: Fetch = fetch): Promise<History> {
  const page = await fetchPage(session, "/m/history", ["runs", "total", "now"], fetchImpl);
  const parsed = page.kind === "found" ? historySchema.safeParse(page.props) : null;
  if (parsed?.success) return { runs: parsed.data.runs.map(asRun), total: parsed.data.total };
  return { runs: (await fetchDownloads(session, fetchImpl)).runs, total: null };
}

const runPageSchema = z.object({
  run: runSchema,
  outcome: z.object({ tone: z.enum(["info", "danger"]), text: z.string() }).nullish(),
  settings: z.array(z.tuple([z.string(), z.string()])),
  log: z.array(z.string()),
});

export interface RunDetail {
  run: MobileRunSummary;
  outcome: { tone: "info" | "danger"; text: string } | null;
  settings: [string, string][];
  /** Null when the PC didn't say. */
  log: string[] | null;
}

/** Null when the run is no longer in History. */
export async function fetchRun(session: Session, id: string, fetchImpl: Fetch = fetch): Promise<RunDetail | null> {
  const page = await fetchPage(session, `/m/history/${encodeURIComponent(id)}`, ["run", "outcome", "settings", "log"], fetchImpl);
  if (page.kind === "missing") return null;
  const parsed = page.kind === "found" ? runPageSchema.safeParse(page.props) : null;
  if (parsed?.success) {
    const { run, outcome, settings, log } = parsed.data;
    return { run: asRun(run), outcome: outcome ?? null, settings, log };
  }
  const run = (await fetchDownloads(session, fetchImpl)).runs.find((item) => item.id === id);
  if (!run) throw new ApiError("refused", UNREADABLE);
  const outcome = run.errorMessage ? { tone: run.status === "failed" ? ("danger" as const) : ("info" as const), text: run.errorMessage } : null;
  return { run, outcome, settings: [], log: null };
}

const browser = z.enum(["firefox", "chrome", "edge", "none"]);
const settingsPageSchema = z.object({
  settings: z.object({
    cookies: z.object({ browser, profile: z.string().optional() }),
    defaultMedia: z.enum(["images", "videos", "all"]),
    historyRetention: z.number(),
    concurrency: z.number(),
    schedule: z.object({
      enabled: z.boolean(),
      frequency: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("daily"), time: z.string() }),
        z.object({ kind: z.literal("everyHours"), hours: z.number() }),
      ]),
    }),
  }),
  offline: z.object({
    enabled: z.boolean(),
    quality: z.enum(["high", "balanced", "compact"]),
    phoneBudgetMB: z.number(),
    pcCacheMB: z.number(),
    onlyWhenPluggedIn: z.boolean(),
  }),
});

export type PhoneSettings = Pick<Settings, "cookies" | "defaultMedia" | "historyRetention" | "concurrency" | "schedule">;

export interface PcSettings {
  settings: PhoneSettings;
  offline: Pick<OfflineSettings, "enabled" | "quality" | "phoneBudgetMB" | "pcCacheMB" | "onlyWhenPluggedIn">;
}

export async function fetchSettings(session: Session, fetchImpl: Fetch = fetch): Promise<PcSettings> {
  const page = await fetchPage(session, "/m/settings", ["settings", "offline"], fetchImpl);
  const parsed = page.kind === "found" ? settingsPageSchema.safeParse(page.props) : null;
  if (!parsed?.success) throw new ApiError("refused", UNREADABLE);
  return parsed.data;
}

/** Whether scheduled updates skip this account; null when the PC didn't say. */
export async function fetchPaused(session: Session, folder: string, fetchImpl: Fetch = fetch): Promise<boolean | null> {
  const page = await fetchPage(session, albumHref(folder), ["account", "paused"], fetchImpl);
  const parsed = page.kind === "found" ? z.object({ paused: z.boolean() }).safeParse(page.props) : null;
  return parsed?.success ? parsed.data.paused : null;
}

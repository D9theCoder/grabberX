import "server-only";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { DEFAULT_OFFLINE_SETTINGS, offlineSettingsPatchSchema, offlineSettingsSchema } from "@grabberx/shared/lib/offline";
import type { OfflineSettings, OfflineSettingsPatch } from "@grabberx/shared/lib/offline";
import { isReserved, isValidFolderName } from "@/server/paths";
import { applyOfflineCacheDir } from "@/server/offline/cache";
import { gatherHome, getSettings, writeAtomic } from "@/server/store";

function offlineFile(): string {
  return join(gatherHome(), "offline.json");
}

function normalizeAccounts(accounts: OfflineSettings["accounts"]): OfflineSettings["accounts"] {
  if (accounts === "all") return "all";
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const raw of accounts) {
    const folder = raw.trim();
    if (!isValidFolderName(folder) || isReserved(folder)) continue;
    const key = folder.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(folder);
  }
  return kept;
}

/**
 * Keeps every saved value that is still valid and ignores the rest. That also reads a first-version file:
 * its `image`, `video` and `prepareInBackground` keys are not in the schema, so they fall away.
 */
function validSavedValues(json: unknown): Partial<OfflineSettings> {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return {};
  const record = json as Record<string, unknown>;
  const valid: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(offlineSettingsSchema.shape)) {
    if (key === "version" || record[key] === undefined) continue;
    const result = schema.safeParse(record[key]);
    if (result.success) valid[key] = result.data;
  }
  return valid as Partial<OfflineSettings>;
}

function mergeSettings(base: OfflineSettings, patch: OfflineSettingsPatch & { cacheDir?: string }): OfflineSettings {
  return {
    version: 2,
    enabled: patch.enabled ?? base.enabled,
    accounts: patch.accounts !== undefined ? normalizeAccounts(patch.accounts) : base.accounts,
    includeImages: patch.includeImages ?? base.includeImages,
    includeVideos: patch.includeVideos ?? base.includeVideos,
    selection: patch.selection ?? base.selection,
    newestCount: patch.newestCount ?? base.newestCount,
    quality: patch.quality ?? base.quality,
    phoneBudgetMB: patch.phoneBudgetMB ?? base.phoneBudgetMB,
    pcCacheMB: patch.pcCacheMB ?? base.pcCacheMB,
    onlyWhenPluggedIn: patch.onlyWhenPluggedIn ?? base.onlyWhenPluggedIn,
    pauseImages: patch.pauseImages ?? base.pauseImages,
    pauseVideos: patch.pauseVideos ?? base.pauseVideos,
    gpuAllVideos: patch.gpuAllVideos ?? base.gpuAllVideos,
    cacheDir: patch.cacheDir ?? base.cacheDir,
  };
}

async function readOfflineSettings(): Promise<OfflineSettings> {
  const defaults: OfflineSettings = { ...DEFAULT_OFFLINE_SETTINGS };
  let raw: string;
  try {
    raw = await readFile(offlineFile(), "utf8");
  } catch {
    return defaults;
  }
  try {
    return mergeSettings(defaults, validSavedValues(JSON.parse(raw)));
  } catch {
    return defaults;
  }
}

export async function getOfflineSettings(): Promise<OfflineSettings> {
  const settings = await readOfflineSettings();
  applyOfflineCacheDir(settings.cacheDir);
  return settings;
}

/**
 * Checks a folder for the copies and returns it as a full path ("" for the default). It must be a full path outside the
 * media library (the library lists every folder it finds as an account) that this app can write to.
 */
export async function resolveOfflineCacheDir(input: string): Promise<string> {
  const trimmed = input.trim();
  if (!trimmed) return "";
  if (trimmed.length > 500) throw new Error("That folder path is too long.");
  if (!isAbsolute(trimmed)) throw new Error("Use a full path, like D:\\grabberX-offline.");
  const dir = resolve(trimmed);
  const mediaRoot = (await getSettings()).mediaRoot;
  if (mediaRoot) {
    const inside = relative(resolve(mediaRoot), dir);
    if (!inside.startsWith("..") && !isAbsolute(inside)) throw new Error("Choose a folder outside your media library.");
  }
  try {
    await mkdir(dir, { recursive: true });
    const probe = join(dir, `.write-test-${process.pid}.tmp`);
    await writeFile(probe, "");
    await rm(probe, { force: true });
  } catch {
    throw new Error("grabberX can't write to that folder.");
  }
  return dir;
}

/** Saves the folder for the copies. The caller moves the copies first (`moveOfflineCopies`). */
export async function saveOfflineCacheDir(dir: string): Promise<OfflineSettings> {
  const current = await readOfflineSettings();
  const next = { ...current, cacheDir: dir };
  await mkdir(gatherHome(), { recursive: true });
  await writeAtomic(offlineFile(), `${JSON.stringify(next, null, 2)}\n`);
  applyOfflineCacheDir(dir);
  return next;
}

export async function saveOfflineSettings(patch: OfflineSettingsPatch): Promise<OfflineSettings> {
  const parsed = offlineSettingsPatchSchema.safeParse(patch);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "That offline setting isn't valid.");
  }
  const current = await getOfflineSettings();
  const next = mergeSettings(current, parsed.data);
  await mkdir(gatherHome(), { recursive: true });
  await writeAtomic(offlineFile(), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

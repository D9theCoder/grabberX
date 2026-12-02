import "server-only";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_OFFLINE_SETTINGS, offlineSettingsPatchSchema, offlineSettingsSchema } from "@/lib/offline";
import type { OfflineSettings, OfflineSettingsPatch } from "@/lib/offline";
import { isReserved, isValidFolderName } from "@/server/paths";
import { gatherHome, writeAtomic } from "@/server/store";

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

function mergeSettings(base: OfflineSettings, patch: OfflineSettingsPatch | Partial<OfflineSettings>): OfflineSettings {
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
  };
}

export async function getOfflineSettings(): Promise<OfflineSettings> {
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

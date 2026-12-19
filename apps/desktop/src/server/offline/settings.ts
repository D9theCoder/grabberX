import "server-only";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { offlineAccountRuleSchema, offlineSettingsPatchSchema, offlineSettingsSchema } from "@grabberx/shared/lib/offline";
import type { OfflineAccountRule, OfflineSettings, OfflineSettingsPatch } from "@grabberx/shared/lib/offline";
import { applyOfflineCacheDir } from "@/server/offline/cache";
import { isReserved, isValidFolderName } from "@/server/paths";
import { serial } from "@/server/pool";
import { gatherHome, getSettings, readJson, writeJson } from "@/server/store";

const offlineFile = () => join(gatherHome(), "offline.json");

/** Account folder names as a settings file keeps them: real folders only, one per name whatever its case. */
export function normalizeAccountFolders(names: readonly string[]): string[] {
  const kept = new Map<string, string>();
  for (const folder of names.map((name) => name.trim())) {
    const key = folder.toLowerCase();
    if (isValidFolderName(folder) && !isReserved(folder) && !kept.has(key)) kept.set(key, folder);
  }
  return [...kept.values()];
}

/** The fields of a saved settings file that are still valid, so one bad value doesn't reset the rest. */
export function validFields(
  shape: Record<string, { safeParse(value: unknown): { success: boolean; data?: unknown } }>,
  json: unknown,
): Record<string, unknown> {
  const record = (typeof json === "object" && json !== null ? json : {}) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(shape).flatMap(([key, schema]) => {
      const parsed = record[key] === undefined ? null : schema.safeParse(record[key]);
      return parsed?.success ? [[key, parsed.data]] : [];
    }),
  );
}

/**
 * Account rules as a settings file keeps them: one per real folder, whatever the case of its name, and only the ones
 * that say anything. `inherit` with nothing else set is the same as no rule.
 */
export function normalizeAccountRules(rules: Record<string, unknown>): Record<string, OfflineAccountRule> {
  const kept: Record<string, OfflineAccountRule> = {};
  const folders = normalizeAccountFolders(Object.keys(rules));
  // The first spelling of a name wins, as in `normalizeAccountFolders`.
  const byKey = new Map<string, unknown>();
  for (const [name, rule] of Object.entries(rules)) if (!byKey.has(name.trim().toLowerCase())) byKey.set(name.trim().toLowerCase(), rule);
  for (const folder of folders) {
    const parsed = offlineAccountRuleSchema.safeParse(byKey.get(folder.toLowerCase()));
    if (!parsed.success) continue;
    const rule = Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => value !== undefined)) as OfflineAccountRule;
    if (rule.mode === "inherit" && Object.keys(rule).length === 1) continue;
    kept[folder] = rule;
  }
  return kept;
}

/** Also reads older files: their own keys are not in the schema, so they fall away. One bad account rule drops only itself. */
async function readOfflineSettings(): Promise<OfflineSettings> {
  const json = await readJson(offlineFile());
  const saved = offlineSettingsSchema.parse(validFields(offlineSettingsSchema.shape, json));
  const rawRules = (json as { accountRules?: unknown } | undefined)?.accountRules;
  const accountRules = typeof rawRules === "object" && rawRules !== null ? normalizeAccountRules(rawRules as Record<string, unknown>) : {};
  return { ...saved, accountRules, ...(saved.accounts === "all" ? {} : { accounts: normalizeAccountFolders(saved.accounts) }) };
}

export async function getOfflineSettings(): Promise<OfflineSettings> {
  const settings = await readOfflineSettings();
  applyOfflineCacheDir(settings.cacheDir);
  return settings;
}

// One change at a time: the desktop and a phone saving together must not undo each other.
const writes = serial();

function update(change: Partial<OfflineSettings>, rule?: { folder: string; rule: OfflineAccountRule | null }): Promise<OfflineSettings> {
  return writes(async () => {
    const current = await readOfflineSettings();
    const next: OfflineSettings = { ...current, ...change };
    if (rule) {
      // Read and changed inside the one write, so a phone and the PC changing two accounts at once keep both.
      const key = rule.folder.trim().toLowerCase();
      const others = Object.fromEntries(Object.entries(next.accountRules).filter(([name]) => name.toLowerCase() !== key));
      next.accountRules = normalizeAccountRules(rule.rule ? { ...others, [rule.folder.trim()]: rule.rule } : others);
    }
    await writeJson(offlineFile(), next);
    applyOfflineCacheDir(next.cacheDir);
    return next;
  });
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
    if (inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)) throw new Error("Choose a folder outside your media library.");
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
export function saveOfflineCacheDir(dir: string): Promise<OfflineSettings> {
  return update({ cacheDir: dir });
}

export async function saveOfflineSettings(patch: OfflineSettingsPatch): Promise<OfflineSettings> {
  const parsed = offlineSettingsPatchSchema.safeParse(patch);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "That offline setting isn't valid.");
  const { accountRule, ...rest } = parsed.data;
  const change = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)) as Partial<OfflineSettings>;
  if (change.accounts !== undefined && change.accounts !== "all") change.accounts = normalizeAccountFolders(change.accounts);
  if (change.accountRules !== undefined) change.accountRules = normalizeAccountRules(change.accountRules);
  return update(change, accountRule);
}

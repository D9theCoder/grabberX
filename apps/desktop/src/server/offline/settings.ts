import "server-only";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { offlineSettingsPatchSchema, offlineSettingsSchema } from "@grabberx/shared/lib/offline";
import type { OfflineSettings, OfflineSettingsPatch } from "@grabberx/shared/lib/offline";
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

/** Also reads a first-version file: its own keys are not in the schema, so they fall away. */
async function readOfflineSettings(): Promise<OfflineSettings> {
  const saved = offlineSettingsSchema.parse(validFields(offlineSettingsSchema.shape, await readJson(offlineFile())));
  return saved.accounts === "all" ? saved : { ...saved, accounts: normalizeAccountFolders(saved.accounts) };
}

export async function getOfflineSettings(): Promise<OfflineSettings> {
  const settings = await readOfflineSettings();
  applyOfflineCacheDir(settings.cacheDir);
  return settings;
}

// One change at a time: the desktop and a phone saving together must not undo each other.
const writes = serial();

function update(change: Partial<OfflineSettings>): Promise<OfflineSettings> {
  return writes(async () => {
    const next: OfflineSettings = { ...(await readOfflineSettings()), ...change };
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
  const change = Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => value !== undefined)) as Partial<OfflineSettings>;
  if (change.accounts !== undefined && change.accounts !== "all") change.accounts = normalizeAccountFolders(change.accounts);
  return update(change);
}

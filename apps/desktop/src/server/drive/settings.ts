import "server-only";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_DRIVE_SETTINGS, driveSettingsPatchSchema, driveSettingsSchema } from "@grabberx/shared/lib/drive";
import type { DriveSettings, DriveSettingsPatch } from "@grabberx/shared/lib/drive";
import { isReserved, isValidFolderName } from "@/server/paths";
import { gatherHome, writeAtomic } from "@/server/store";

const SETTINGS_STATE = Symbol.for("gather.drive.settings");

interface SettingsCache {
  home: string;
  settings: DriveSettings | null;
}

function cache(): SettingsCache {
  const holder = globalThis as unknown as Record<symbol, SettingsCache | undefined>;
  const home = gatherHome();
  const existing = holder[SETTINGS_STATE];
  if (existing && existing.home === home) return existing;
  const fresh: SettingsCache = { home, settings: null };
  holder[SETTINGS_STATE] = fresh;
  return fresh;
}

function driveFile(): string {
  return join(gatherHome(), "drive.json");
}

function normalizeAccounts(accounts: readonly string[]): string[] {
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

function validSavedValues(json: unknown): Partial<DriveSettings> {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return {};
  const record = json as Record<string, unknown>;
  const valid: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(driveSettingsSchema.shape)) {
    if (key === "version" || record[key] === undefined) continue;
    const parsed = schema.safeParse(record[key]);
    if (parsed.success) valid[key] = parsed.data;
  }
  return valid as Partial<DriveSettings>;
}

function mergeSettings(base: DriveSettings, patch: Partial<DriveSettings>): DriveSettings {
  return {
    version: 1,
    enabled: patch.enabled ?? base.enabled,
    accounts: patch.accounts !== undefined ? normalizeAccounts(patch.accounts) : base.accounts,
    cacheLimitMB: patch.cacheLimitMB ?? base.cacheLimitMB,
    rootFolderName: patch.rootFolderName ?? base.rootFolderName,
    rootFolderId: patch.rootFolderId !== undefined ? patch.rootFolderId : base.rootFolderId,
    encrypt: patch.encrypt ?? base.encrypt,
  };
}

export async function getDriveSettings(): Promise<DriveSettings> {
  const state = cache();
  if (state.settings) return state.settings;
  const defaults: DriveSettings = { ...DEFAULT_DRIVE_SETTINGS };
  let raw: string;
  try {
    raw = await readFile(driveFile(), "utf8");
  } catch {
    state.settings = defaults;
    return defaults;
  }
  try {
    const loaded = mergeSettings(defaults, validSavedValues(JSON.parse(raw)));
    state.settings = loaded;
    return loaded;
  } catch {
    state.settings = defaults;
    return defaults;
  }
}

/** Fast check whether Drive sync is currently enabled. Never starts network or background work. */
export async function isDriveEnabled(): Promise<boolean> {
  return (await getDriveSettings()).enabled;
}

export async function saveDriveSettings(patch: DriveSettingsPatch): Promise<DriveSettings> {
  const parsed = driveSettingsPatchSchema.safeParse(patch);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Those Drive settings aren't valid.");
  }
  const current = await getDriveSettings();
  return write(mergeSettings(current, parsed.data));
}

async function write(next: DriveSettings): Promise<DriveSettings> {
  await mkdir(gatherHome(), { recursive: true });
  await writeAtomic(driveFile(), `${JSON.stringify(next, null, 2)}\n`);
  cache().settings = next;
  return next;
}

export async function saveDriveRootFolderId(rootFolderId: string | null): Promise<void> {
  const current = await getDriveSettings();
  if (current.rootFolderId === rootFolderId) return;
  await write({ ...current, rootFolderId });
}

export async function saveDriveEncryption(encrypt: boolean): Promise<DriveSettings> {
  return write({ ...(await getDriveSettings()), encrypt });
}

/** Updates the selected Drive sync accounts list when a synced local folder is renamed. Returns true if it was selected. */
export async function renameDriveAccountSetting(from: string, to: string): Promise<boolean> {
  const current = await getDriveSettings();
  if (!current.enabled) return false;
  const fromKey = from.toLowerCase();
  if (!current.accounts.some((name) => name.toLowerCase() === fromKey)) return false;
  const updated = current.accounts.map((name) => (name.toLowerCase() === fromKey ? to : name));
  await saveDriveSettings({ accounts: updated });
  return true;
}

export function resetDriveSettingsCache(): void {
  cache().settings = null;
}

/** Overridable base URLs for testing against a local fake Google Drive server. */
export function driveApiBase(): string {
  return (process.env.GATHER_DRIVE_API_BASE || "https://www.googleapis.com").replace(/\/+$/, "");
}

export function driveAuthBase(): string {
  return (process.env.GATHER_DRIVE_AUTH_BASE || "https://accounts.google.com").replace(/\/+$/, "");
}

export function driveTokenUrl(): string {
  return process.env.GATHER_DRIVE_TOKEN_URL || "https://oauth2.googleapis.com/token";
}

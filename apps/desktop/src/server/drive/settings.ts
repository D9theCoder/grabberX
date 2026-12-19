import "server-only";
import { join } from "node:path";
import { driveSettingsPatchSchema, driveSettingsSchema } from "@grabberx/shared/lib/drive";
import type { DriveSettings, DriveSettingsPatch } from "@grabberx/shared/lib/drive";
import { normalizeAccountFolders, validFields } from "@/server/offline/settings";
import { serial } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, readJson, writeJson } from "@/server/store";

/** What a Drive module keeps in memory, made anew for another state folder so it never sees the previous one's. */
export function perHome<T>(name: string, create: () => T): T {
  const slot = globalSingleton(name, () => ({ home: "", value: undefined as T | undefined }));
  const home = gatherHome();
  if (slot.home !== home || slot.value === undefined) Object.assign(slot, { home, value: create() });
  return slot.value!;
}

const memory = () => perHome("drive.settings", () => ({ settings: null as DriveSettings | null, writes: serial() }));
const driveFile = () => join(gatherHome(), "drive.json");

export async function getDriveSettings(): Promise<DriveSettings> {
  const held = memory();
  if (!held.settings) {
    const saved = driveSettingsSchema.parse(validFields(driveSettingsSchema.shape, await readJson(driveFile())));
    held.settings ??= { ...saved, accounts: normalizeAccountFolders(saved.accounts), keepOnPc: normalizeAccountFolders(saved.keepOnPc) };
  }
  return held.settings;
}

/** Fast check whether Drive sync is currently enabled. Never starts network or background work. */
export async function isDriveEnabled(): Promise<boolean> {
  return (await getDriveSettings()).enabled;
}

/** One change at a time: the engine remembering its folder must not write back what the user just changed. */
function update(change: (current: DriveSettings) => Partial<DriveSettings>): Promise<DriveSettings> {
  return memory().writes(async () => {
    const current = await getDriveSettings();
    const next = { ...current, ...change(current) };
    await writeJson(driveFile(), next);
    memory().settings = next;
    return next;
  });
}

export async function saveDriveSettings(patch: DriveSettingsPatch): Promise<DriveSettings> {
  const parsed = driveSettingsPatchSchema.safeParse(patch);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Those Drive settings aren't valid.");
  const { enabled, accounts, keepOnPc, cacheLimitMB, uploadConcurrency, paused } = parsed.data;
  return update(() => ({
    ...(enabled === undefined ? {} : { enabled }),
    ...(accounts === undefined ? {} : { accounts: normalizeAccountFolders(accounts) }),
    ...(keepOnPc === undefined ? {} : { keepOnPc: normalizeAccountFolders(keepOnPc) }),
    ...(cacheLimitMB === undefined ? {} : { cacheLimitMB }),
    ...(uploadConcurrency === undefined ? {} : { uploadConcurrency }),
    ...(paused === undefined ? {} : { paused }),
  }));
}

export async function saveDriveRootFolderId(rootFolderId: string | null): Promise<void> {
  if ((await getDriveSettings()).rootFolderId !== rootFolderId) await update(() => ({ rootFolderId }));
}

export function saveDriveEncryption(encrypt: boolean): Promise<DriveSettings> {
  return update(() => ({ encrypt }));
}

/** Updates the selected Drive sync accounts list when a synced local folder is renamed. Returns true if it was selected. */
export async function renameDriveAccountSetting(from: string, to: string): Promise<boolean> {
  const current = await getDriveSettings();
  const fromKey = from.toLowerCase();
  const matches = (name: string) => name.toLowerCase() === fromKey;
  if (!current.enabled || !current.accounts.some(matches)) return false;
  await update(({ accounts }) => ({ accounts: normalizeAccountFolders(accounts.map((name) => (matches(name) ? to : name))) }));
  return true;
}

/** Takes a deleted folder out of the accounts that sync, or puts it back after an undo. Returns true if that changed anything. */
export async function setDriveAccountSelected(account: string, selected: boolean): Promise<boolean> {
  const key = account.toLowerCase();
  const had = (await getDriveSettings()).accounts.some((name) => name.toLowerCase() === key);
  if (had === selected) return false;
  await update(({ accounts }) => ({
    accounts: normalizeAccountFolders(selected ? [...accounts, account] : accounts.filter((name) => name.toLowerCase() !== key)),
  }));
  return true;
}

export function resetDriveSettingsCache(): void {
  memory().settings = null;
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

import "server-only";
import { join } from "node:path";
import { driveSettingsPatchSchema, driveSettingsSchema } from "@grabberx/shared/lib/drive";
import type { DriveSettings, DriveSettingsPatch } from "@grabberx/shared/lib/drive";
import { isReserved, isValidFolderName } from "@/server/paths";
import { serial } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, readJsonFile, setAsideDamaged, writeJson } from "@/server/store";

/** Account folder names as the settings file keeps them: real folders only, one per name whatever its case. */
function normalizeAccountFolders(names: readonly string[]): string[] {
  const kept = new Map<string, string>();
  for (const folder of names.map((name) => name.trim())) {
    const key = folder.toLowerCase();
    if (isValidFolderName(folder) && !isReserved(folder) && !kept.has(key)) kept.set(key, folder);
  }
  return [...kept.values()];
}

/** The fields of a saved settings file that are still valid, so one bad value doesn't reset the rest. */
function validFields(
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

/** What a Drive module keeps in memory, made anew for another state folder so it never sees the previous one's. */
export function perHome<T>(name: string, create: () => T): T {
  const slot = globalSingleton(name, () => ({ home: "", value: undefined as T | undefined }));
  const home = gatherHome();
  if (slot.home !== home || slot.value === undefined) Object.assign(slot, { home, value: create() });
  return slot.value!;
}

const memory = () => perHome("drive.settings", () => ({ settings: null as DriveSettings | null, writes: serial() }));
const driveFile = () => join(gatherHome(), "drive.json");
/** The last Drive settings that were saved whole, for when drive.json is found damaged. */
const backupFile = () => join(gatherHome(), "drive.json.bak");

function parseSettings(json: unknown): DriveSettings {
  const saved = driveSettingsSchema.parse(validFields(driveSettingsSchema.shape, json));
  return { ...saved, accounts: normalizeAccountFolders(saved.accounts), keepOnPc: normalizeAccountFolders(saved.keepOnPc) };
}

/** Null when drive.json is there but can't be opened right now: nothing may be saved over it meanwhile. */
async function readSettings(): Promise<DriveSettings | null> {
  const read = await readJsonFile(driveFile());
  if (read.kind === "ok") return parseSettings(read.value);
  if (read.kind === "missing") return parseSettings(undefined);
  if (read.kind === "busy") {
    console.warn("grabberX: the Google Drive settings couldn't be opened; trying again later.", read.error);
    return null;
  }
  const aside = await setAsideDamaged(driveFile());
  const backup = await readJsonFile(backupFile());
  console.warn(`grabberX: the Google Drive settings were damaged${aside ? ` and kept as ${aside}` : ""}; ${backup.kind === "ok" ? "the saved copy" : "the defaults"} are used.`);
  return parseSettings(backup.kind === "ok" ? backup.value : undefined);
}

/** Settings that can't be opened right now read as the defaults (Drive off) until they can; they are not kept. */
export async function getDriveSettings(): Promise<DriveSettings> {
  const held = memory();
  if (held.settings) return held.settings;
  const read = await readSettings();
  if (!read) return parseSettings(undefined);
  held.settings ??= read;
  return held.settings;
}

/** Fast check whether Drive sync is currently enabled. Never starts network or background work. */
export async function isDriveEnabled(): Promise<boolean> {
  return (await getDriveSettings()).enabled;
}

/** One change at a time: the engine remembering its folder must not write back what the user just changed. */
function update(change: (current: DriveSettings) => Partial<DriveSettings>): Promise<DriveSettings> {
  return memory().writes(async () => {
    const current = memory().settings ?? (await readSettings());
    // Writing the defaults plus this change over settings that are only locked for a moment would lose the rest.
    if (!current) throw new Error("The Google Drive settings couldn't be read just now, so nothing was changed. Try again in a moment.");
    const next = { ...current, ...change(current) };
    await writeJson(driveFile(), next, { durable: true });
    // Second, so the backup always holds settings that were whole when written.
    await writeJson(backupFile(), next, { durable: true }).catch((error: unknown) => console.warn("grabberX: could not keep a copy of the Google Drive settings.", error));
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

/** Gives a renamed folder its place in the accounts that sync and in those kept on this PC. Returns true if it was to sync. */
export async function renameDriveAccountSetting(from: string, to: string): Promise<boolean> {
  const current = await getDriveSettings();
  const fromKey = from.toLowerCase();
  const matches = (name: string) => name.toLowerCase() === fromKey;
  if (![...current.accounts, ...current.keepOnPc].some(matches)) return false;
  const renamed = (names: readonly string[]) => normalizeAccountFolders(names.map((name) => (matches(name) ? to : name)));
  await update(({ accounts, keepOnPc }) => ({ accounts: renamed(accounts), keepOnPc: renamed(keepOnPc) }));
  return current.accounts.some(matches);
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

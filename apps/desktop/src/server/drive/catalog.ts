import "server-only";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { DriveFileEntry } from "@grabberx/shared/lib/drive";
import { perHome } from "@/server/drive/settings";
import { parseRelativePath } from "@/server/media";
import { serial } from "@/server/pool";
import { gatherHome, readJsonFile, setAsideDamaged, writeAtomic } from "@/server/store";

interface StoredCatalog {
  version: 1;
  accounts: Record<string, DriveFileEntry[]>;
  /** Account-relative paths deleted through the app (desktop or phone) so they never reappear as Drive-only. */
  hidden?: Record<string, string[]>;
  /** Of the hidden ones, those whose copy on Drive is to go as well, with when that was asked (`removals.ts`). */
  removals?: Record<string, Record<string, number>>;
  /** Local account renames waiting to be applied to the remote Drive folder on the next sync pass. */
  pendingRenames?: Record<string, string>;
}

/** Every map is keyed by the lowercase account folder name. */
interface Catalog {
  byAccount: Map<string, { account: string; files: Map<string, DriveFileEntry> }>;
  hidden: Map<string, { account: string; paths: Set<string> }>;
  removals: Map<string, { account: string; paths: Map<string, number> }>;
  pendingRenames: Map<string, { from: string; to: string }>;
  /** Cleared by every change. */
  versionTag: string | null;
  /**
   * The file is there but couldn't be opened. Reads see an empty catalog for now, the next call tries the file
   * again, and nothing is written: saving the empty one would lose the hidden files and pending renames.
   */
  unreadable?: true;
}

const catalogFile = () => join(gatherHome(), "drive-index.json");
/**
 * Written when the hidden files or pending renames change, the parts a Drive sync can't rebuild, so a damaged
 * catalog doesn't bring deleted files back or leave a renamed account twice on Drive.
 */
const backupFile = () => join(gatherHome(), "drive-index.json.bak");

function normalizePath(relPath: string): string {
  try {
    return parseRelativePath(relPath).join("/");
  } catch {
    return relPath.replaceAll("\\", "/").replace(/^\/+/, "");
  }
}

const emptyCatalog = (): Catalog => ({ byAccount: new Map(), hidden: new Map(), removals: new Map(), pendingRenames: new Map(), versionTag: null });

function parseCatalog(json: unknown): Catalog {
  const catalog = emptyCatalog();
  const saved = json as Partial<StoredCatalog> | undefined;
  if (saved?.version !== 1 || !saved.accounts) return catalog;
  for (const [account, entries] of Object.entries(saved.accounts)) {
    if (!Array.isArray(entries)) continue;
    const files = new Map(
      entries.filter((entry) => typeof entry?.fileId === "string" && typeof entry.path === "string").map((entry) => [entry.path, entry]),
    );
    catalog.byAccount.set(account.toLowerCase(), { account, files });
  }
  for (const [account, paths] of Object.entries(saved.hidden ?? {})) {
    if (!Array.isArray(paths)) continue;
    const kept = new Set(paths.filter((path) => typeof path === "string" && path.length > 0).map(normalizePath));
    if (kept.size > 0) catalog.hidden.set(account.toLowerCase(), { account, paths: kept });
  }
  for (const [account, paths] of Object.entries(saved.removals ?? {})) {
    const kept = new Map(Object.entries(paths ?? {}).filter(([path, at]) => path.length > 0 && typeof at === "number"));
    if (kept.size > 0) catalog.removals.set(account.toLowerCase(), { account, paths: kept });
  }
  for (const [from, to] of Object.entries(saved.pendingRenames ?? {})) {
    if (from && typeof to === "string" && to) catalog.pendingRenames.set(from.toLowerCase(), { from, to });
  }
  return catalog;
}

/**
 * A missing index starts empty and is rebuilt by the next Drive sync. A damaged one is kept aside and replaced by
 * the backup, whose account lists the next sync brings up to date.
 */
async function loadCatalog(): Promise<Catalog> {
  const read = await readJsonFile(catalogFile());
  if (read.kind === "ok") return parseCatalog(read.value);
  if (read.kind === "missing") return emptyCatalog();
  if (read.kind === "busy") {
    console.warn("grabberX: the Google Drive catalog couldn't be opened; trying again later.", read.error);
    return { ...emptyCatalog(), unreadable: true };
  }
  const aside = await setAsideDamaged(catalogFile());
  const backup = await readJsonFile(backupFile());
  console.warn(`grabberX: the Google Drive catalog was damaged${aside ? ` and kept as ${aside}` : ""}; ${backup.kind === "ok" ? "the saved copy" : "an empty one"} is used.`);
  return backup.kind === "ok" ? parseCatalog(backup.value) : emptyCatalog();
}

const memory = () =>
  perHome("drive.catalog", () => ({
    loading: null as Promise<Catalog> | null,
    saving: null as Promise<void> | null,
    writes: serial(),
    /** The hidden files and renames the backup was last written with. */
    backedUp: null as string | null,
  }));

/** Every caller waits for the one load: reading half of it, or saving over it, would lose what the file holds. */
function ensureLoaded(): Promise<Catalog> {
  const held = memory();
  if (held.loading) return held.loading;
  const loading = loadCatalog().then((catalog) => {
    // Not kept, so the next caller reads the file again.
    if (catalog.unreadable && held.loading === loading) held.loading = null;
    return catalog;
  });
  held.loading = loading;
  return loading;
}

/** What the backup must hold: what a Drive sync can't rebuild. */
function unrebuildable(catalog: Catalog): string {
  const hidden = [...catalog.hidden.values()].map((group) => [group.account.toLowerCase(), [...group.paths].sort()]).sort();
  const renames = [...catalog.pendingRenames.values()].map((item) => [item.from.toLowerCase(), item.to]).sort();
  const removals = [...catalog.removals.values()].map((group) => [group.account.toLowerCase(), [...group.paths.keys()].sort()]).sort();
  return JSON.stringify([hidden, renames, removals]);
}

function stored(catalog: Catalog): StoredCatalog {
  const hidden = [...catalog.hidden.values()].filter((group) => group.paths.size > 0).map((group) => [group.account, [...group.paths]]);
  const renames = [...catalog.pendingRenames.values()].map((item) => [item.from, item.to]);
  const removals = [...catalog.removals.values()].filter((group) => group.paths.size > 0).map((group) => [group.account, Object.fromEntries(group.paths)]);
  return {
    version: 1,
    accounts: Object.fromEntries([...catalog.byAccount.values()].map((group) => [group.account, [...group.files.values()]])),
    ...(hidden.length > 0 ? { hidden: Object.fromEntries(hidden) } : {}),
    ...(removals.length > 0 ? { removals: Object.fromEntries(removals) } : {}),
    ...(renames.length > 0 ? { pendingRenames: Object.fromEntries(renames) } : {}),
  };
}

/** Applies a change and saves it, unless it says nothing changed. */
async function mutate(change: (catalog: Catalog) => boolean): Promise<void> {
  const catalog = await ensureLoaded();
  if (catalog.unreadable) throw new Error("The Google Drive catalog couldn't be opened just now.");
  if (!change(catalog)) return;
  catalog.versionTag = null;
  const held = memory();
  // Changes made while a write is under way share the next one: the whole index is written each time, and several
  // uploads finish at once.
  held.saving ??= held.writes(async () => {
    held.saving = null;
    const data = `${JSON.stringify(stored(catalog))}\n`;
    await writeAtomic(catalogFile(), data, { durable: true });
    const kept = unrebuildable(catalog);
    if (held.backedUp !== kept) {
      await writeAtomic(backupFile(), data, { durable: true });
      held.backedUp = kept;
    }
  });
  await held.saving;
}

/**
 * Changes only when what the Library shows does: every sync rewrites each entry's time and Google's short-lived
 * thumbnail links, in whatever order Drive listed them, and open pages must not reload for that.
 */
export async function getDriveCatalogVersion(): Promise<string> {
  const catalog = await ensureLoaded();
  if (catalog.versionTag === null) {
    const { accounts, hidden, pendingRenames } = stored(catalog);
    const lines = Object.entries(accounts).flatMap(([account, files]) =>
      files.map((file) => JSON.stringify({ ...file, account, syncedAt: 0, thumbnailLink: undefined })),
    );
    const rest = JSON.stringify([Object.keys(accounts).sort(), hidden, pendingRenames]);
    catalog.versionTag = createHash("sha1").update([...lines.sort(), rest].join("\n")).digest("hex").slice(0, 12);
  }
  return catalog.versionTag;
}

/** False while the catalog's file can't be opened, when every account looks empty. */
export const isDriveCatalogReadable = async (): Promise<boolean> => !(await ensureLoaded()).unreadable;

/** All account names currently known in the Drive catalog with at least one visible (non-deleted) file. */
export async function listDriveAccounts(): Promise<Array<{ account: string; lastSyncedAt: number }>> {
  const { byAccount, hidden } = await ensureLoaded();
  const list: Array<{ account: string; lastSyncedAt: number }> = [];
  for (const [key, group] of byAccount) {
    const gone = hidden.get(key)?.paths;
    const visible = [...group.files.values()].filter((entry) => !gone?.has(entry.path));
    if (visible.length === 0) continue;
    list.push({ account: group.account, lastSyncedAt: visible.reduce((latest, entry) => Math.max(latest, entry.syncedAt), 0) });
  }
  return list.sort((a, b) => (a.account < b.account ? -1 : a.account > b.account ? 1 : 0));
}

export async function listDriveAccountFiles(account: string, options?: { includeHidden?: boolean }): Promise<DriveFileEntry[]> {
  const { byAccount, hidden } = await ensureLoaded();
  const key = account.toLowerCase();
  const files = [...(byAccount.get(key)?.files.values() ?? [])];
  const gone = options?.includeHidden ? undefined : hidden.get(key)?.paths;
  return gone ? files.filter((entry) => !gone.has(entry.path)) : files;
}

/** `account/path` of every file deleted through the app, whose copy on Drive must stay out of sight. */
export async function listHiddenDriveFiles(): Promise<string[]> {
  return [...(await ensureLoaded()).hidden.values()].flatMap(({ account, paths }) => [...paths].map((path) => `${account}/${path}`)).sort();
}

export async function findDriveFile(account: string, relPath: string): Promise<DriveFileEntry | null> {
  const { byAccount, hidden } = await ensureLoaded();
  const key = account.toLowerCase();
  const path = normalizePath(relPath);
  if (hidden.get(key)?.paths.has(path)) return null;
  return byAccount.get(key)?.files.get(path) ?? null;
}

export function replaceDriveAccountFiles(account: string, entries: readonly DriveFileEntry[]): Promise<void> {
  return mutate(({ byAccount }) => {
    byAccount.set(account.toLowerCase(), { account, files: new Map(entries.map((entry) => [entry.path, entry])) });
    return true;
  });
}

/** Forgets accounts whose folders are no longer on Drive, so their files count as not backed up again. */
export function retainDriveAccounts(names: readonly string[]): Promise<void> {
  const keep = new Set(names.map((name) => name.toLowerCase()));
  return mutate(({ byAccount }) => {
    const gone = [...byAccount.keys()].filter((key) => !keep.has(key));
    for (const key of gone) byAccount.delete(key);
    return gone.length > 0;
  });
}

export function recordDriveUploadedFile(entry: DriveFileEntry): Promise<void> {
  return mutate(({ byAccount, hidden, removals }) => {
    const key = entry.account.toLowerCase();
    const group = byAccount.get(key) ?? { account: entry.account, files: new Map<string, DriveFileEntry>() };
    byAccount.set(key, group);
    group.files.set(entry.path, entry);
    // A previously deleted file that was re-created locally and uploaded again is shown again.
    const gone = hidden.get(key);
    if (gone?.paths.delete(entry.path) && gone.paths.size === 0) hidden.delete(key);
    unqueue(removals, key, [entry.path]);
    return true;
  });
}

function unqueue(removals: Catalog["removals"], key: string, paths: Iterable<string>): boolean {
  const group = removals.get(key);
  if (!group) return false;
  const before = group.paths.size;
  for (const path of paths) group.paths.delete(path);
  if (group.paths.size === 0) removals.delete(key);
  return group.paths.size !== before;
}

/** Files deleted by the user: out of sight now, and off Drive once no paired phone has them either (`removals.ts`). */
export async function removeDriveFiles(account: string, relPaths: readonly string[], at = Date.now()): Promise<void> {
  if (relPaths.length === 0) return;
  await hideDriveFiles(account, relPaths);
  await mutate(({ removals }) => {
    const key = account.toLowerCase();
    const group = removals.get(key) ?? { account, paths: new Map<string, number>() };
    for (const path of relPaths) group.paths.set(normalizePath(path), at);
    removals.set(key, group);
    return true;
  });
}

/** `removeDriveFiles` for every file of an account that still shows. Returns their paths. */
export async function removeDriveAccount(account: string): Promise<string[]> {
  const paths = (await listDriveAccountFiles(account)).map((entry) => entry.path);
  await removeDriveFiles(account, paths);
  return paths;
}

export async function listDriveRemovals(): Promise<Array<{ account: string; path: string; at: number }>> {
  return [...(await ensureLoaded()).removals.values()].flatMap(({ account, paths }) => [...paths].map(([path, at]) => ({ account, path, at })));
}

/** The file a removal is about, hidden as it is. */
export async function driveFileToRemove(account: string, path: string): Promise<DriveFileEntry | null> {
  return (await ensureLoaded()).byAccount.get(account.toLowerCase())?.files.get(path) ?? null;
}

/** Its copy went to Drive's trash. The removal stays until a listing shows no other copy of the same path. */
export function forgetDriveFile(account: string, path: string): Promise<void> {
  return mutate(({ byAccount }) => byAccount.get(account.toLowerCase())?.files.delete(path) ?? false);
}

/**
 * Records a file deleted through the app (desktop or phone) so it never reappears as Drive-only.
 * Never touches Google Drive itself: `removeDriveFiles` is for a file that goes from there too.
 */
export function hideDriveFile(account: string, relPath: string): Promise<void> {
  return hideDriveFiles(account, [relPath]);
}

/** Batch version of `hideDriveFile`, e.g. for files moved out of an account when splitting mixed sites. */
export function hideDriveFiles(account: string, relPaths: readonly string[]): Promise<void> {
  if (relPaths.length === 0) return Promise.resolve();
  return mutate(({ hidden }) => {
    const key = account.toLowerCase();
    const group = hidden.get(key) ?? { account, paths: new Set<string>() };
    let changed = false;
    for (const relPath of relPaths) {
      const path = normalizePath(relPath);
      if (group.paths.has(path)) continue;
      group.paths.add(path);
      changed = true;
    }
    if (!changed) return false;
    hidden.set(key, group);
    return true;
  });
}

/** Undoes `hideDriveFiles` and `removeDriveFiles`: the files show again and stay on Drive. */
export function unhideDriveFiles(account: string, paths: readonly string[]): Promise<void> {
  return mutate(({ hidden, removals }) => {
    const key = account.toLowerCase();
    const unqueued = unqueue(removals, key, paths.map(normalizePath));
    const group = hidden.get(key);
    if (!group) return unqueued;
    const before = group.paths.size;
    for (const path of paths) group.paths.delete(path);
    if (group.paths.size === before) return unqueued;
    if (group.paths.size === 0) hidden.delete(key);
    return true;
  });
}

/** Undoes `hideDriveFile` for a file that came back from the Recycle Bin. */
export function unhideDriveFile(account: string, relPath: string): Promise<void> {
  return unhideDriveFiles(account, [normalizePath(relPath)]);
}

/**
 * Moves catalog entries and hidden-file records to the renamed account folder, and schedules a
 * non-destructive remote Drive folder rename (`PATCH`) on the next sync pass so the old name
 * does not reappear as a duplicate Drive-only account.
 */
export function renameDriveAccountCatalog(from: string, to: string, options?: { trackRemoteRename?: boolean }): Promise<void> {
  return mutate(({ byAccount, hidden, removals, pendingRenames }) => {
    const fromKey = from.toLowerCase();
    const toKey = to.toLowerCase();
    let changed = false;
    const group = byAccount.get(fromKey);
    const synced = Boolean(group && group.files.size > 0);
    if (group) {
      const files = new Map([...group.files].map(([path, entry]) => [path, { ...entry, account: to }]));
      byAccount.delete(fromKey);
      byAccount.set(toKey, { account: to, files });
      changed = true;
    }
    const gone = hidden.get(fromKey);
    if (gone) {
      hidden.delete(fromKey);
      hidden.set(toKey, { account: to, paths: gone.paths });
      changed = true;
    }
    const going = removals.get(fromKey);
    if (going) {
      removals.delete(fromKey);
      removals.set(toKey, { account: to, paths: going.paths });
      changed = true;
    }
    // A rename still waiting that ended at `from` now ends at `to`; renamed back, there is nothing left to do.
    const earlier = [...pendingRenames].find(([, item]) => item.to.toLowerCase() === fromKey);
    if (earlier) {
      const [key, item] = earlier;
      if (item.from === to) pendingRenames.delete(key);
      else pendingRenames.set(key, { from: item.from, to });
      changed = true;
    } else if (from !== to && (synced || options?.trackRemoteRename)) {
      pendingRenames.set(fromKey, { from, to });
      changed = true;
    }
    return changed;
  });
}

export async function getPendingDriveRenames(): Promise<Array<{ from: string; to: string }>> {
  return [...(await ensureLoaded()).pendingRenames.values()];
}

export function clearPendingDriveRename(from: string): Promise<void> {
  return mutate(({ pendingRenames }) => pendingRenames.delete(from.toLowerCase()));
}

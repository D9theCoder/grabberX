import "server-only";
import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DriveFileEntry } from "@grabberx/shared/lib/drive";
import { parseRelativePath } from "@/server/media";
import { gatherHome, writeAtomic } from "@/server/store";

interface StoredCatalog {
  version: 1;
  updatedAt: number;
  accounts: Record<string, DriveFileEntry[]>;
  /** Account-relative paths deleted through the app (desktop or phone) so they never reappear as Drive-only. */
  hidden?: Record<string, string[]>;
  /** Local account renames waiting to be applied to the remote Drive folder on the next sync pass. */
  pendingRenames?: Record<string, string>;
}

interface CatalogState {
  home: string;
  loaded: boolean;
  updatedAt: number;
  /** Keyed by lowercase account folder name -> canonical account name + path-indexed entries. */
  byAccount: Map<string, { account: string; files: Map<string, DriveFileEntry> }>;
  /** Keyed by lowercase account folder name -> canonical account name + hidden relative paths. */
  hiddenByAccount: Map<string, { account: string; paths: Set<string> }>;
  /** Keyed by lowercase old account name -> { from, to } pending Drive folder rename. */
  pendingRenames: Map<string, { from: string; to: string }>;
  versionTag: string;
}

const CATALOG_STATE = Symbol.for("gather.drive.catalog");

function state(): CatalogState {
  const holder = globalThis as unknown as Record<symbol, CatalogState | undefined>;
  const home = gatherHome();
  const existing = holder[CATALOG_STATE];
  if (existing && existing.home === home) return existing;
  const fresh: CatalogState = {
    home,
    loaded: false,
    updatedAt: 0,
    byAccount: new Map(),
    hiddenByAccount: new Map(),
    pendingRenames: new Map(),
    versionTag: "0",
  };
  holder[CATALOG_STATE] = fresh;
  return fresh;
}

function catalogFile(): string {
  return join(gatherHome(), "drive-index.json");
}

function normalizePath(relPath: string): string {
  try {
    return parseRelativePath(relPath).join("/");
  } catch {
    return relPath.replaceAll("\\", "/").replace(/^\/+/, "");
  }
}

function recomputeVersion(s: CatalogState): void {
  const hash = createHash("sha1");
  hash.update(String(s.updatedAt));
  const keys = [...s.byAccount.keys()].sort();
  for (const key of keys) {
    const group = s.byAccount.get(key)!;
    const hidden = s.hiddenByAccount.get(key)?.paths.size ?? 0;
    hash.update(`|${group.account}:${group.files.size}:${hidden}`);
  }
  const renameKeys = [...s.pendingRenames.keys()].sort();
  for (const key of renameKeys) {
    const item = s.pendingRenames.get(key)!;
    hash.update(`|r:${item.from}->${item.to}`);
  }
  s.versionTag = hash.digest("hex").slice(0, 12);
}

async function ensureLoaded(): Promise<CatalogState> {
  const s = state();
  if (s.loaded) return s;
  s.loaded = true;
  try {
    const raw = await readFile(catalogFile(), "utf8");
    const parsed = JSON.parse(raw) as Partial<StoredCatalog>;
    if (parsed.version === 1 && parsed.accounts && typeof parsed.accounts === "object") {
      s.updatedAt = typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0;
      for (const [account, entries] of Object.entries(parsed.accounts)) {
        if (!Array.isArray(entries)) continue;
        const map = new Map<string, DriveFileEntry>();
        for (const entry of entries) {
          if (entry && typeof entry.fileId === "string" && typeof entry.path === "string") {
            map.set(entry.path, entry);
          }
        }
        s.byAccount.set(account.toLowerCase(), { account, files: map });
      }
      if (parsed.hidden && typeof parsed.hidden === "object") {
        for (const [account, paths] of Object.entries(parsed.hidden)) {
          if (!Array.isArray(paths)) continue;
          const set = new Set<string>();
          for (const p of paths) if (typeof p === "string" && p.length > 0) set.add(normalizePath(p));
          if (set.size > 0) s.hiddenByAccount.set(account.toLowerCase(), { account, paths: set });
        }
      }
      if (parsed.pendingRenames && typeof parsed.pendingRenames === "object") {
        for (const [from, to] of Object.entries(parsed.pendingRenames)) {
          if (typeof from === "string" && typeof to === "string" && from.length > 0 && to.length > 0) {
            s.pendingRenames.set(from.toLowerCase(), { from, to });
          }
        }
      }
      recomputeVersion(s);
    }
  } catch {
    // Missing or unreadable index starts empty and rebuilds on next Drive sync.
  }
  return s;
}

async function persist(s: CatalogState): Promise<void> {
  const accounts: Record<string, DriveFileEntry[]> = {};
  for (const group of s.byAccount.values()) {
    accounts[group.account] = [...group.files.values()];
  }
  const hidden: Record<string, string[]> = {};
  for (const group of s.hiddenByAccount.values()) {
    if (group.paths.size > 0) hidden[group.account] = [...group.paths];
  }
  const pendingRenames: Record<string, string> = {};
  for (const item of s.pendingRenames.values()) {
    pendingRenames[item.from] = item.to;
  }
  const payload: StoredCatalog = {
    version: 1,
    updatedAt: s.updatedAt,
    accounts,
    ...(Object.keys(hidden).length > 0 ? { hidden } : {}),
    ...(Object.keys(pendingRenames).length > 0 ? { pendingRenames } : {}),
  };
  await mkdir(gatherHome(), { recursive: true });
  await writeAtomic(catalogFile(), `${JSON.stringify(payload)}\n`);
}

export async function getDriveCatalogVersion(): Promise<string> {
  return (await ensureLoaded()).versionTag;
}

/** All account names currently known in the Drive catalog with at least one visible (non-deleted) file. */
export async function listDriveAccounts(): Promise<Array<{ account: string; lastSyncedAt: number }>> {
  const s = await ensureLoaded();
  const list: Array<{ account: string; lastSyncedAt: number }> = [];
  for (const [key, group] of s.byAccount) {
    if (group.files.size === 0) continue;
    const hidden = s.hiddenByAccount.get(key)?.paths;
    let visible = 0;
    let latest = 0;
    for (const entry of group.files.values()) {
      if (hidden?.has(entry.path)) continue;
      visible += 1;
      if (entry.syncedAt > latest) latest = entry.syncedAt;
    }
    if (visible === 0) continue;
    list.push({ account: group.account, lastSyncedAt: latest });
  }
  list.sort((a, b) => (a.account < b.account ? -1 : a.account > b.account ? 1 : 0));
  return list;
}

export async function listDriveAccountFiles(
  account: string,
  options?: { includeHidden?: boolean },
): Promise<DriveFileEntry[]> {
  const s = await ensureLoaded();
  const key = account.toLowerCase();
  const group = s.byAccount.get(key);
  if (!group) return [];
  if (options?.includeHidden) return [...group.files.values()];
  const hidden = s.hiddenByAccount.get(key)?.paths;
  if (!hidden || hidden.size === 0) return [...group.files.values()];
  const visible: DriveFileEntry[] = [];
  for (const entry of group.files.values()) {
    if (!hidden.has(entry.path)) visible.push(entry);
  }
  return visible;
}

export async function findDriveFile(account: string, relPath: string): Promise<DriveFileEntry | null> {
  const s = await ensureLoaded();
  const key = account.toLowerCase();
  const normalized = normalizePath(relPath);
  if (s.hiddenByAccount.get(key)?.paths.has(normalized)) return null;
  const group = s.byAccount.get(key);
  return group?.files.get(normalized) ?? null;
}

export async function replaceDriveAccountFiles(account: string, entries: readonly DriveFileEntry[]): Promise<void> {
  const s = await ensureLoaded();
  const map = new Map<string, DriveFileEntry>();
  for (const entry of entries) map.set(entry.path, entry);
  s.byAccount.set(account.toLowerCase(), { account, files: map });
  s.updatedAt = Date.now();
  recomputeVersion(s);
  await persist(s);
}

export async function recordDriveUploadedFile(entry: DriveFileEntry): Promise<void> {
  const s = await ensureLoaded();
  const key = entry.account.toLowerCase();
  let group = s.byAccount.get(key);
  if (!group) {
    group = { account: entry.account, files: new Map() };
    s.byAccount.set(key, group);
  }
  group.files.set(entry.path, entry);
  // If a previously deleted file is re-created locally and uploaded again, unhide it.
  const hidden = s.hiddenByAccount.get(key);
  if (hidden?.paths.delete(entry.path) && hidden.paths.size === 0) {
    s.hiddenByAccount.delete(key);
  }
  s.updatedAt = Date.now();
  recomputeVersion(s);
  await persist(s);
}

/**
 * Records a file deleted through the app (desktop or phone) so it never reappears as Drive-only.
 * Never touches Google Drive itself.
 */
export async function hideDriveFile(account: string, relPath: string): Promise<void> {
  const s = await ensureLoaded();
  const key = account.toLowerCase();
  const normalized = normalizePath(relPath);
  let hidden = s.hiddenByAccount.get(key);
  if (!hidden) {
    hidden = { account, paths: new Set() };
    s.hiddenByAccount.set(key, hidden);
  }
  if (hidden.paths.has(normalized)) return;
  hidden.paths.add(normalized);
  s.updatedAt = Date.now();
  recomputeVersion(s);
  await persist(s);
}

/**
 * Moves catalog entries and hidden-file records to the renamed account folder, and schedules a
 * non-destructive remote Drive folder rename (`PATCH`) on the next sync pass so the old name
 * does not reappear as a duplicate Drive-only account.
 */
export async function renameDriveAccountCatalog(
  from: string,
  to: string,
  options?: { trackRemoteRename?: boolean },
): Promise<void> {
  const s = await ensureLoaded();
  const fromKey = from.toLowerCase();
  const toKey = to.toLowerCase();
  const existingGroup = s.byAccount.get(fromKey);
  const existingHidden = s.hiddenByAccount.get(fromKey);
  const hadCatalog = Boolean(existingGroup && existingGroup.files.size > 0);
  let changed = false;

  if (existingGroup) {
    const movedFiles = new Map<string, DriveFileEntry>();
    for (const [path, entry] of existingGroup.files) {
      movedFiles.set(path, { ...entry, account: to });
    }
    if (fromKey !== toKey) s.byAccount.delete(fromKey);
    s.byAccount.set(toKey, { account: to, files: movedFiles });
    changed = true;
  }

  if (existingHidden) {
    if (fromKey !== toKey) s.hiddenByAccount.delete(fromKey);
    s.hiddenByAccount.set(toKey, { account: to, paths: new Set(existingHidden.paths) });
    changed = true;
  }

  // Chain any existing pending rename whose target was `from`, otherwise record `from -> to` if synced.
  let chained = false;
  for (const [origKey, item] of s.pendingRenames) {
    if (item.to.toLowerCase() === fromKey) {
      if (item.from === to) {
        s.pendingRenames.delete(origKey);
      } else {
        s.pendingRenames.set(origKey, { from: item.from, to });
      }
      chained = true;
      changed = true;
      break;
    }
  }
  if (!chained && from !== to && (hadCatalog || options?.trackRemoteRename)) {
    s.pendingRenames.set(fromKey, { from, to });
    changed = true;
  }

  if (!changed) return;
  s.updatedAt = Date.now();
  recomputeVersion(s);
  await persist(s);
}

export async function getPendingDriveRenames(): Promise<Array<{ from: string; to: string }>> {
  const s = await ensureLoaded();
  return [...s.pendingRenames.values()];
}

export async function clearPendingDriveRename(from: string): Promise<void> {
  const s = await ensureLoaded();
  if (!s.pendingRenames.delete(from.toLowerCase())) return;
  s.updatedAt = Date.now();
  recomputeVersion(s);
  await persist(s);
}

export async function clearDriveCatalog(): Promise<void> {
  const s = await ensureLoaded();
  s.byAccount.clear();
  s.hiddenByAccount.clear();
  s.pendingRenames.clear();
  s.updatedAt = Date.now();
  recomputeVersion(s);
  await persist(s);
}

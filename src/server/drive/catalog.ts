import "server-only";
import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DriveFileEntry } from "@/lib/drive";
import { gatherHome, writeAtomic } from "@/server/store";

interface StoredCatalog {
  version: 1;
  updatedAt: number;
  accounts: Record<string, DriveFileEntry[]>;
}

interface CatalogState {
  home: string;
  loaded: boolean;
  updatedAt: number;
  /** Keyed by lowercase account folder name -> canonical account name + path-indexed entries. */
  byAccount: Map<string, { account: string; files: Map<string, DriveFileEntry> }>;
  versionTag: string;
}

const CATALOG_STATE = Symbol.for("gather.drive.catalog");

function state(): CatalogState {
  const holder = globalThis as unknown as Record<symbol, CatalogState | undefined>;
  const home = gatherHome();
  const existing = holder[CATALOG_STATE];
  if (existing && existing.home === home) return existing;
  const fresh: CatalogState = { home, loaded: false, updatedAt: 0, byAccount: new Map(), versionTag: "0" };
  holder[CATALOG_STATE] = fresh;
  return fresh;
}

function catalogFile(): string {
  return join(gatherHome(), "drive-index.json");
}

function recomputeVersion(s: CatalogState): void {
  const hash = createHash("sha1");
  hash.update(String(s.updatedAt));
  const keys = [...s.byAccount.keys()].sort();
  for (const key of keys) {
    const group = s.byAccount.get(key)!;
    hash.update(`|${group.account}:${group.files.size}`);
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
  const payload: StoredCatalog = { version: 1, updatedAt: s.updatedAt, accounts };
  await mkdir(gatherHome(), { recursive: true });
  await writeAtomic(catalogFile(), `${JSON.stringify(payload)}\n`);
}

export async function getDriveCatalogVersion(): Promise<string> {
  return (await ensureLoaded()).versionTag;
}

/** All account names currently known in the Drive catalog. */
export async function listDriveAccounts(): Promise<Array<{ account: string; lastSyncedAt: number }>> {
  const s = await ensureLoaded();
  const list: Array<{ account: string; lastSyncedAt: number }> = [];
  for (const group of s.byAccount.values()) {
    if (group.files.size === 0) continue;
    let latest = 0;
    for (const entry of group.files.values()) {
      if (entry.syncedAt > latest) latest = entry.syncedAt;
    }
    list.push({ account: group.account, lastSyncedAt: latest });
  }
  list.sort((a, b) => (a.account < b.account ? -1 : a.account > b.account ? 1 : 0));
  return list;
}

export async function listDriveAccountFiles(account: string): Promise<DriveFileEntry[]> {
  const s = await ensureLoaded();
  const group = s.byAccount.get(account.toLowerCase());
  return group ? [...group.files.values()] : [];
}

export async function findDriveFile(account: string, relPath: string): Promise<DriveFileEntry | null> {
  const s = await ensureLoaded();
  const group = s.byAccount.get(account.toLowerCase());
  return group?.files.get(relPath) ?? null;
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
  s.updatedAt = Date.now();
  recomputeVersion(s);
  await persist(s);
}

export async function clearDriveCatalog(): Promise<void> {
  const s = await ensureLoaded();
  s.byAccount.clear();
  s.updatedAt = Date.now();
  recomputeVersion(s);
  await persist(s);
}

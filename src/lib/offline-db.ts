import {
  OFFLINE_DB_NAME,
  OFFLINE_DB_VERSION,
  OFFLINE_FILES_CACHE,
  OFFLINE_LEGACY_FILES_CACHES,
  OFFLINE_THUMBS_CACHE,
} from "@/lib/offline";
import type { MediaKind } from "@/components/gallery/types";
import { stopBackgroundDownload } from "@/lib/offline-background";
import type {
  OfflineIndexAccount,
  OfflineIndexFile,
  OfflineIndexResponse,
} from "@/lib/offline";

/** Written by the first version of offline sync; only ever removed. */
const LEGACY_AUTOSYNC_KEY = "gather-m-last-autosync";

export interface OfflineSyncMeta {
  key: "sync";
  indexVersion: string;
  lastSyncedAt: number;
  totalFiles: number;
  thumbCount: number;
  enabled: boolean;
  /** The preset ids the stored copies were made with. A different one from the PC means they are out of date. */
  imagePreset?: string;
  videoPreset?: string;
  /** Copies the PC plans for this phone, how many are saved, their size, and how many are still to come. */
  fileTotal?: number;
  fileCount?: number;
  fileBytes?: number;
  filePending?: number;
  fileFailed?: number;
}

/** A copy saved in the files cache. This list, not the cache, is what the sync engine trusts and reports. */
export interface OfflineCopyRecord {
  id: string;
  url: string;
  v: string;
  kind: MediaKind;
  preset: string;
  bytes: number;
}

function requestPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed."));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed."));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted."));
  });
}

/** Pure reconciliation of an offline file list against a full or incremental server index response. */
export function reconcileOfflineFiles(
  existing: readonly OfflineIndexFile[],
  response: Pick<OfflineIndexResponse, "incremental" | "files" | "removed">,
): OfflineIndexFile[] {
  if (!response.incremental) {
    return [...response.files];
  }
  const map = new Map<string, OfflineIndexFile>();
  for (const file of existing) map.set(file.id, file);
  for (const id of response.removed ?? []) map.delete(id);
  for (const file of response.files) map.set(file.id, file);
  return [...map.values()];
}

export class OfflineDb {
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(
    private readonly factory?: IDBFactory,
    private readonly dbName: string = OFFLINE_DB_NAME,
  ) {}

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    const idb = this.factory ?? (typeof globalThis !== "undefined" ? globalThis.indexedDB : undefined);
    if (!idb) {
      return Promise.reject(new Error("IndexedDB is not available in this browser."));
    }
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = idb.open(this.dbName, OFFLINE_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta", { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains("accounts")) {
          db.createObjectStore("accounts", { keyPath: "folder" });
        }
        if (!db.objectStoreNames.contains("copies")) {
          db.createObjectStore("copies", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("files")) {
          const filesStore = db.createObjectStore("files", { keyPath: "id" });
          filesStore.createIndex("by_account", "account", { unique: false });
          filesStore.createIndex("by_account_folder", ["account", "folder"], { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        db.onclose = () => {
          this.dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        this.dbPromise = null;
        reject(req.error ?? new Error("Could not open offline database."));
      };
    });
    return this.dbPromise;
  }

  async getMeta(): Promise<OfflineSyncMeta | null> {
    const db = await this.open();
    const tx = db.transaction("meta", "readonly");
    const record = await requestPromise(tx.objectStore("meta").get("sync") as IDBRequest<OfflineSyncMeta | undefined>);
    return record ?? null;
  }

  async setMeta(meta: OfflineSyncMeta): Promise<void> {
    const db = await this.open();
    const tx = db.transaction("meta", "readwrite");
    tx.objectStore("meta").put(meta);
    await transactionDone(tx);
  }

  async listAccounts(): Promise<OfflineIndexAccount[]> {
    const db = await this.open();
    const tx = db.transaction("accounts", "readonly");
    const rows = await requestPromise(tx.objectStore("accounts").getAll() as IDBRequest<OfflineIndexAccount[]>);
    rows.sort((a, b) => (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0));
    return rows;
  }

  async listFiles(account?: string, folder?: string): Promise<OfflineIndexFile[]> {
    const db = await this.open();
    const tx = db.transaction("files", "readonly");
    const store = tx.objectStore("files");
    if (account !== undefined && folder !== undefined) {
      const index = store.index("by_account_folder");
      return requestPromise(index.getAll([account, folder]) as IDBRequest<OfflineIndexFile[]>);
    }
    if (account !== undefined) {
      const index = store.index("by_account");
      return requestPromise(index.getAll(account) as IDBRequest<OfflineIndexFile[]>);
    }
    return requestPromise(store.getAll() as IDBRequest<OfflineIndexFile[]>);
  }

  async patchMeta(patch: Partial<Omit<OfflineSyncMeta, "key">>): Promise<OfflineSyncMeta | null> {
    const current = await this.getMeta();
    if (!current) return null;
    const next = { ...current, ...patch };
    await this.setMeta(next);
    return next;
  }

  async listCopies(): Promise<OfflineCopyRecord[]> {
    const db = await this.open();
    const tx = db.transaction("copies", "readonly");
    return requestPromise(tx.objectStore("copies").getAll() as IDBRequest<OfflineCopyRecord[]>);
  }

  async putCopies(records: readonly OfflineCopyRecord[]): Promise<void> {
    if (records.length === 0) return;
    const db = await this.open();
    const tx = db.transaction("copies", "readwrite");
    for (const record of records) tx.objectStore("copies").put(record);
    await transactionDone(tx);
  }

  async deleteCopies(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const db = await this.open();
    const tx = db.transaction("copies", "readwrite");
    for (const id of ids) tx.objectStore("copies").delete(id);
    await transactionDone(tx);
  }

  async applySyncResponse(
    response: OfflineIndexResponse,
    syncedAt: number,
    thumbCount?: number,
  ): Promise<OfflineSyncMeta> {
    const db = await this.open();
    const previous = await this.getMeta().catch(() => null);
    const tx = db.transaction(["meta", "accounts", "files"], "readwrite");
    const accountsStore = tx.objectStore("accounts");
    const filesStore = tx.objectStore("files");
    const metaStore = tx.objectStore("meta");

    accountsStore.clear();
    for (const account of response.accounts) {
      accountsStore.put(account);
    }

    if (!response.incremental) {
      filesStore.clear();
      for (const file of response.files) {
        filesStore.put(file);
      }
    } else {
      for (const id of response.removed ?? []) {
        filesStore.delete(id);
      }
      for (const file of response.files) {
        filesStore.put(file);
      }
    }

    const meta: OfflineSyncMeta = {
      key: "sync",
      indexVersion: response.version,
      lastSyncedAt: syncedAt,
      totalFiles: response.totalFiles,
      thumbCount: thumbCount ?? previous?.thumbCount ?? 0,
      enabled: response.enabled,
      ...(previous?.imagePreset ? { imagePreset: previous.imagePreset } : {}),
      ...(previous?.videoPreset ? { videoPreset: previous.videoPreset } : {}),
      fileTotal: previous?.fileTotal ?? 0,
      fileCount: previous?.fileCount ?? 0,
      fileBytes: previous?.fileBytes ?? 0,
      filePending: previous?.filePending ?? 0,
      fileFailed: previous?.fileFailed ?? 0,
    };
    metaStore.put(meta);
    await transactionDone(tx);
    return meta;
  }

  async clear(): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(["meta", "accounts", "files", "copies"], "readwrite");
    tx.objectStore("meta").clear();
    tx.objectStore("accounts").clear();
    tx.objectStore("files").clear();
    tx.objectStore("copies").clear();
    await transactionDone(tx);
  }

  async close(): Promise<void> {
    if (!this.dbPromise) return;
    const db = await this.dbPromise.catch(() => null);
    db?.close();
    this.dbPromise = null;
  }
}

let sharedDb: OfflineDb | null = null;

export function getOfflineDb(): OfflineDb {
  sharedDb ??= new OfflineDb();
  return sharedDb;
}

/** Clears IndexedDB and the offline media caches (thumbnails and saved copies, including those of older versions). */
export async function wipeOfflineStorage(db: OfflineDb = getOfflineDb()): Promise<void> {
  // First, so a download finishing now cannot refill what is being cleared.
  await stopBackgroundDownload();
  await db.clear().catch(() => {});
  if (typeof caches !== "undefined") {
    await Promise.all([
      caches.delete(OFFLINE_THUMBS_CACHE).catch(() => false),
      caches.delete(OFFLINE_FILES_CACHE).catch(() => false),
      ...OFFLINE_LEGACY_FILES_CACHES.map((name) => caches.delete(name).catch(() => false)),
    ]);
  }
  try {
    window.localStorage.removeItem(LEGACY_AUTOSYNC_KEY);
  } catch {
    // ignore
  }
}

/** Called when the PC revokes this phone (401) or when the user forgets this phone. */
export async function wipeAllOnRevoke(db: OfflineDb = getOfflineDb()): Promise<void> {
  await wipeOfflineStorage(db);
  if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    navigator.serviceWorker.controller?.postMessage({ type: "CLEAR_CACHE" });
  }
}

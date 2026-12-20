import "server-only";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { GB } from "@grabberx/shared/lib/smooth-cache";
import { PC_LIMITS, sizeLabel } from "@grabberx/shared/lib/storage";
import type { PcClearable, PcLimited, PcStorage, PcStorageItem } from "@grabberx/shared/lib/storage";
import { accountBytes } from "@/lib/storage";
import type { AccountStorage, StorageOverview } from "@/lib/storage";
import { listAccountMedia } from "@/server/gallery-media";
import { listAccounts } from "@/server/library";
import { mapLimit } from "@/server/pool";
import { clearDriveCache, driveCacheRoot, driveCacheUse } from "@/server/drive/cache";
import { applyDriveSettings } from "@/server/drive/commands";
import { getDriveSettings } from "@/server/drive/settings";
import { freeGB } from "@/server/disk-space";
import { defaultOfflineCacheDir, getDerivativeCache, offlineFilesCacheDir } from "@/server/offline/cache";
import { notifyOfflineSettingsChanged } from "@/server/offline/engine";
import { getOfflineSettings, saveOfflineSettings } from "@/server/offline/settings";
import { clearOfflineThumbs, OFFLINE_THUMBS_MB, offlineThumbDir } from "@/server/offline/thumbs";
import { saveAndApplySettings } from "@/server/settings-commands";
import { aiDir, aiEngineBytes } from "@/server/smooth/ai-runtime";
import { clearCopies, getCacheSettings, saveCacheSettings, smoothCacheDir } from "@/server/smooth/cache";
import { gatherHome, getSettings } from "@/server/store";
import { clearThumbCache, pruneThumbCache, thumbCacheDir } from "@/server/thumbs";

/** The bytes of a folder's files; 0 when it isn't there. `skip` are folders counted elsewhere. */
async function folderBytes(dir: string, skip: ReadonlySet<string> = new Set()): Promise<number> {
  const entries = await readdir(/*turbopackIgnore: true*/ dir, { withFileTypes: true }).catch(() => []);
  const sizes = await mapLimit(entries, 8, async (entry) => {
    const path = join(/*turbopackIgnore: true*/ dir, entry.name);
    if (entry.isDirectory()) return skip.has(path) ? 0 : folderBytes(path, skip);
    if (!entry.isFile()) return 0;
    return (await stat(path).catch(() => null))?.size ?? 0;
  });
  return sizes.reduce((sum, size) => sum + size, 0);
}

/** What the PC stores besides the library, with the limit and the free space of each. Slow: it looks at every file. */
export async function pcStorage(): Promise<PcStorage> {
  const home = gatherHome();
  const [settings, offline, drive, smooth] = await Promise.all([getSettings(), getOfflineSettings(), getDriveSettings(), getCacheSettings()]);
  const copies = getDerivativeCache();
  const apart = new Set([thumbCacheDir(), offlineThumbDir(), smoothCacheDir(), driveCacheRoot(), aiDir(), defaultOfflineCacheDir(), offlineFilesCacheDir()]);
  const [, driveUse, thumbs, smoothBytes, phoneThumbs, aiEngine, appData, homeFree, copiesFree] = await Promise.all([
    copies.load(),
    driveCacheUse(),
    folderBytes(thumbCacheDir()),
    folderBytes(smoothCacheDir()),
    folderBytes(offlineThumbDir()),
    aiEngineBytes(),
    folderBytes(home, apart),
    freeGB(home),
    freeGB(offlineFilesCacheDir()),
  ]);
  const freeBytes = homeFree === null ? null : homeFree * GB;
  const items: PcStorageItem[] = [
    // A folder not made yet answers nothing; the default one is on the same disk as the rest.
    { id: "phoneCopies", bytes: copies.bytes, limitMB: offline.pcCacheMB, freeBytes: copiesFree === null ? (offline.cacheDir ? null : freeBytes) : copiesFree * GB },
    { id: "driveCache", bytes: driveUse.opened, limitMB: drive.cacheLimitMB, freeBytes },
    { id: "driveKept", bytes: driveUse.kept, freeBytes, count: drive.keepOnPc.length },
    { id: "thumbs", bytes: thumbs, limitMB: settings.thumbCacheMB, freeBytes },
    { id: "smooth", bytes: smoothBytes, limitMB: Math.round(smooth.limitGB * 1024), freeBytes },
    { id: "phoneThumbs", bytes: phoneThumbs, fixedMB: OFFLINE_THUMBS_MB, freeBytes },
    { id: "aiEngine", bytes: aiEngine, freeBytes },
    { id: "appData", bytes: appData, freeBytes },
  ];
  return { items, freeBytes, offlineOn: offline.enabled, smoothDays: smooth.days };
}

/** Each goes through the code that owns the files, so a video that plays or a file still being fetched is safe. */
const CLEAR: Record<PcClearable, () => Promise<unknown>> = {
  phoneCopies: () => getDerivativeCache().clear(),
  driveCache: clearDriveCache,
  thumbs: clearThumbCache,
  smooth: clearCopies,
  phoneThumbs: clearOfflineThumbs,
};

export async function clearStorage(id: PcClearable): Promise<void> {
  await CLEAR[id]();
}

const SET_LIMIT: Record<PcLimited, (limitMB: number) => Promise<unknown>> = {
  phoneCopies: async (pcCacheMB) => {
    await saveOfflineSettings({ pcCacheMB });
    notifyOfflineSettingsChanged();
  },
  driveCache: (cacheLimitMB) => applyDriveSettings({ cacheLimitMB }),
  thumbs: async (thumbCacheMB) => {
    await saveAndApplySettings({ thumbCacheMB });
    await pruneThumbCache();
  },
  smooth: async (limitMB) => saveCacheSettings({ ...(await getCacheSettings()), limitGB: limitMB / 1024 }),
};

export async function setStorageLimit(id: PcLimited, limitMB: number): Promise<void> {
  const { minMB, maxMB } = PC_LIMITS[id];
  if (!Number.isInteger(limitMB) || limitMB < minMB || limitMB > maxMB) throw new Error(`Use ${sizeLabel(minMB)} to ${sizeLabel(maxMB)}.`);
  await SET_LIMIT[id](limitMB);
}

export async function storageOverview(): Promise<StorageOverview> {
  const accounts = await listAccounts();
  // A few accounts at a time: each is a folder walk, mostly from the cache the gallery keeps.
  const rows = await mapLimit(accounts, 4, async ({ folder }): Promise<AccountStorage> => {
    const row: AccountStorage = { folder, images: { files: 0, bytes: 0 }, videos: { files: 0, bytes: 0 }, remote: 0 };
    for (const item of await listAccountMedia(folder, true).catch(() => [])) {
      if (item.remote) {
        row.remote++;
        continue;
      }
      const total = item.kind === "video" ? row.videos : row.images;
      total.files++;
      total.bytes += item.size;
    }
    return row;
  });
  return {
    accounts: rows.sort((a, b) => accountBytes(b) - accountBytes(a) || a.folder.localeCompare(b.folder)),
  };
}

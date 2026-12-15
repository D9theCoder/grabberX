import "server-only";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { accountBytes } from "@/lib/storage";
import type { AccountStorage, StorageOverview } from "@/lib/storage";
import { listAccountMedia } from "@/server/gallery-media";
import { listAccounts } from "@/server/library";
import { getDerivativeCache } from "@/server/offline/cache";
import { getOfflineSettings } from "@/server/offline/settings";
import { mapLimit } from "@/server/pool";
import { smoothLibrary } from "@/server/smooth/overview";
import { thumbCacheDir } from "@/server/thumbs";

/** The bytes of the files directly in a folder; 0 when it isn't there. */
async function folderBytes(dir: string): Promise<number> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const sizes = await mapLimit(names, 8, async (name) => {
    const info = await stat(join(dir, name)).catch(() => null);
    return info?.isFile() ? info.size : 0;
  });
  return sizes.reduce((sum, size) => sum + size, 0);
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
  const cache = getDerivativeCache();
  const [thumbnails, , smooth, offline] = await Promise.all([
    folderBytes(thumbCacheDir()),
    cache.load(),
    smoothLibrary().catch(() => ({ usedBytes: 0 })),
    getOfflineSettings(),
  ]);
  return {
    accounts: rows.sort((a, b) => accountBytes(b) - accountBytes(a) || a.folder.localeCompare(b.folder)),
    caches: { thumbnails, phoneCopies: cache.bytes, processedVideos: smooth.usedBytes },
    offlineOn: offline.enabled,
  };
}

/** Deletes every copy made for phones. Answers the bytes freed. */
export function clearPhoneCopies(): Promise<number> {
  return getDerivativeCache().clear();
}

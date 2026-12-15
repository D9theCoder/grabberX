/** What the Storage page shows: how much each account's files take, and grabberX's own caches. */

export interface KindTotal {
  files: number;
  bytes: number;
}

export interface AccountStorage {
  folder: string;
  images: KindTotal;
  videos: KindTotal;
  /** Files only on Google Drive, which take nothing on this PC. */
  remote: number;
}

export interface StorageOverview {
  /** Largest first. */
  accounts: AccountStorage[];
  caches: {
    /** Grid thumbnails, made again as they are needed. */
    thumbnails: number;
    /** Copies prepared for phones that keep the library offline. */
    phoneCopies: number;
    /** Smoothed videos kept to play at once (Settings, Processed videos). */
    processedVideos: number;
  };
  /** Whether phones still collect copies; clearing them then means they are made again. */
  offlineOn: boolean;
}

export function accountBytes(account: AccountStorage): number {
  return account.images.bytes + account.videos.bytes;
}

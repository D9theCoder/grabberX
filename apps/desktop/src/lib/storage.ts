/** What the Storage page shows: how much each account's files take. */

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
}

export function accountBytes(account: AccountStorage): number {
  return account.images.bytes + account.videos.bytes;
}

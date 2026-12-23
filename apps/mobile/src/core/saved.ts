/** What this phone can open by itself, for the Offline tab. */
import { offlineRelPath } from "@grabberx/shared/lib/offline";
import type { OfflineIndexAccount, OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { compareNames } from "@grabberx/shared/lib/post-info";
import type { Listing } from "./listing";
import type { CachedCopy } from "./smooth-copies";

/** A filtered library holding only files saved on this phone, for the Gallery-style Offline tab. */
export interface SavedLibrary {
  listing: Listing;
  bytes: number;
  smoothed: number;
}

/**
 * Builds a `Listing` containing only files saved on this phone (phone downloads, kept files,
 * and cached smoothed videos) so the Offline tab uses the exact same account-grid and album-grid views as Library.
 * Cached smoothed videos whose original left `listing` are still included.
 */
export function savedListingOf(
  listing: Listing | null,
  bytesOf: (file: OfflineIndexFile) => number | null,
  smoothed: readonly CachedCopy[] = [],
): SavedLibrary {
  const base = listing ?? { version: "offline", fetchedAt: 0, accounts: [], files: [] };
  const accountMeta = new Map<string, OfflineIndexAccount>(base.accounts.map((account) => [account.folder.toLowerCase(), account]));
  const keptAccounts = new Map<string, OfflineIndexAccount>();
  const keptFiles: OfflineIndexFile[] = [];
  const seenSmoothed = new Set<string>();
  const smoothKey = (account: string, path: string, version: string) => `${account.toLowerCase()}|${path}|${version}`;
  const smoothByKey = new Map<string, CachedCopy>();
  for (const copy of smoothed) {
    const key = smoothKey(copy.account, copy.path, copy.version);
    if (!smoothByKey.has(key)) smoothByKey.set(key, copy);
  }

  let bytes = 0;
  const addFile = (file: OfflineIndexFile, sizeOnPhone: number) => {
    keptFiles.push(file);
    bytes += sizeOnPhone;
    const key = file.account.toLowerCase();
    const existing = keptAccounts.get(key);
    const meta = existing ?? accountMeta.get(key);
    const account: OfflineIndexAccount = existing ?? {
      folder: meta?.folder ?? file.account,
      site: meta?.site,
      layout: meta?.layout ?? "byType",
      imageCount: 0,
      videoCount: 0,
      totalBytes: 0,
      favorites: meta?.favorites,
      websites: meta?.websites,
    };
    account.imageCount += file.kind === "image" ? 1 : 0;
    account.videoCount += file.kind === "video" ? 1 : 0;
    account.totalBytes += sizeOnPhone;
    keptAccounts.set(key, account);
  };

  for (const file of base.files) {
    const own = bytesOf(file);
    const key = file.kind === "video" ? smoothKey(file.account, offlineRelPath(file.folder, file.filename), file.v) : null;
    const smooth = key ? smoothByKey.get(key) : undefined;
    if (own === null && !smooth) continue;
    if (smooth && key) seenSmoothed.add(key);
    addFile(file, (own ?? 0) + (smooth?.bytes ?? 0));
  }

  // Include cached smoothed videos even if their original is no longer in `listing`.
  for (const copy of smoothed) {
    const key = smoothKey(copy.account, copy.path, copy.version);
    if (seenSmoothed.has(key)) continue;
    seenSmoothed.add(key);
    const cut = copy.path.lastIndexOf("/");
    const folder = cut < 0 ? "" : copy.path.slice(0, cut);
    const filename = copy.path.slice(cut + 1);
    const meta = accountMeta.get(copy.account.toLowerCase());
    const accountName = meta?.folder ?? copy.account;
    addFile(
      {
        id: `${accountName}/${copy.path}`,
        account: accountName,
        folder,
        filename,
        kind: "video",
        size: copy.bytes ?? 0,
        mtime: copy.addedAt,
        v: copy.version,
      },
      copy.bytes ?? 0,
    );
  }

  const accounts = [...keptAccounts.values()].sort((a, b) => compareNames(a.folder, b.folder));
  return {
    listing: { version: base.version, fetchedAt: base.fetchedAt, accounts, files: keptFiles },
    bytes,
    smoothed: seenSmoothed.size,
  };
}

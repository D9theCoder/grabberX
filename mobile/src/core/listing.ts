import type { OfflineIndexAccount, OfflineIndexFile, OfflineIndexResponse } from "@/lib/offline";

/** The PC's library as the phone last saw it. This is what is kept on the phone. */
export interface Listing {
  version: string;
  fetchedAt: number;
  accounts: OfflineIndexAccount[];
  files: OfflineIndexFile[];
}

/**
 * Folds the PC's answer into what the phone holds. Null means the changes can't be applied (nothing to apply
 * them to, or the result doesn't match the PC's file count) and the whole list has to be asked for.
 */
export function applyIndex(previous: Listing | null, response: OfflineIndexResponse, now: number): Listing | null {
  const base = { version: response.version, fetchedAt: now, accounts: response.accounts };
  if (!response.incremental) return { ...base, files: response.files };
  if (!previous) return null;

  let files = previous.files;
  const removed = response.removed ?? [];
  if (response.files.length > 0 || removed.length > 0) {
    const byId = new Map(files.map((file) => [file.id, file]));
    for (const id of removed) byId.delete(id);
    for (const file of response.files) byId.set(file.id, file);
    files = [...byId.values()];
  }
  return files.length === response.totalFiles ? { ...base, files } : null;
}

/** The listing as it is once these files are gone, so they leave the screen before the PC is asked again. */
export function withoutFiles(listing: Listing, ids: ReadonlySet<string>): Listing {
  const gone = listing.files.filter((file) => ids.has(file.id));
  if (gone.length === 0) return listing;
  const accounts = listing.accounts.map((account) => {
    const own = gone.filter((file) => file.account === account.folder);
    if (own.length === 0) return account;
    const videos = own.filter((file) => file.kind === "video").length;
    return {
      ...account,
      imageCount: Math.max(0, account.imageCount - (own.length - videos)),
      videoCount: Math.max(0, account.videoCount - videos),
      totalBytes: Math.max(0, account.totalBytes - own.reduce((sum, file) => sum + file.size, 0)),
    };
  });
  return { ...listing, accounts, files: listing.files.filter((file) => !ids.has(file.id)) };
}

export function withFavorites(listing: Listing, folder: string, keys: readonly string[], on: boolean): Listing {
  const accounts = listing.accounts.map((account) => {
    if (account.folder !== folder) return account;
    const favorites = new Set(account.favorites);
    for (const key of keys) {
      if (on) favorites.add(key);
      else favorites.delete(key);
    }
    return { ...account, favorites: [...favorites] };
  });
  return { ...listing, accounts };
}

/** A damaged or outdated file on the phone counts as no listing. */
export function parseListing(text: string): Listing | null {
  try {
    const value = JSON.parse(text) as Partial<Listing> | null;
    if (typeof value?.version !== "string" || !Array.isArray(value.accounts) || !Array.isArray(value.files)) return null;
    return { version: value.version, fetchedAt: Number(value.fetchedAt) || 0, accounts: value.accounts, files: value.files };
  } catch {
    return null;
  }
}

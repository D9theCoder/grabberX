/** What the phone downloaded by itself, laid over the PC's list, so the library is one whichever of them has a file. */
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import type { OfflineIndexAccount, OfflineIndexFile } from "@grabberx/shared/lib/offline";
import type { PhoneFile } from "../../modules/phone-downloads";
import type { Listing } from "./listing";
import { siteOfFile } from "./phone-folder";

/** The originals on this phone, by file id. Read for every tile on screen, so it is a plain map and not state. */
let held: ReadonlyMap<string, PhoneFile> = new Map();
/** The ids the PC's own list doesn't have. */
let phoneOnly: ReadonlySet<string> = new Set();

/** The file this phone downloaded itself, when it did. */
export const phoneCopyOf = (id: string): PhoneFile | null => held.get(id) ?? null;
export const isPhoneOnly = (id: string): boolean => phoneOnly.has(id);

const idOf = (file: PhoneFile) => `${file.folder}/${file.path}`;

// The same object for a file that hasn't changed: what was worked out from an album holds while its files do.
const entries = new Map<string, OfflineIndexFile>();

function entryOf(file: PhoneFile): OfflineIndexFile | null {
  const id = idOf(file);
  const v = `${file.size.toString(16)}-${file.mtime.toString(16)}`;
  const known = entries.get(id);
  if (known?.v === v) return known;
  const cut = file.path.lastIndexOf("/");
  const filename = file.path.slice(cut + 1);
  const kind = mediaKindOf(filename);
  if (!kind) return null;
  const entry: OfflineIndexFile = {
    id,
    account: file.folder,
    folder: cut < 0 ? "" : file.path.slice(0, cut),
    filename,
    kind,
    size: file.size,
    mtime: file.mtime,
    v,
    ...(file.width && file.height ? { width: file.width, height: file.height } : {}),
    ...(file.seconds ? { duration: file.seconds } : {}),
  };
  entries.set(id, entry);
  return entry;
}

const EMPTY: Listing = { version: "phone", fetchedAt: 0, accounts: [], files: [] };

/** The PC's list with the phone's own files in it. The same list when they add nothing. */
export function mergePhoneFiles(listing: Listing | null, files: readonly PhoneFile[]): Listing | null {
  held = new Map(files.map((file) => [idOf(file), file]));
  for (const id of entries.keys()) if (!held.has(id)) entries.delete(id);
  const base = listing ?? EMPTY;
  const listed = files.length > 0 ? new Map(base.files.map((file, index) => [file.id, index])) : new Map<string, number>();
  let patchedBase: OfflineIndexFile[] | null = null;
  const extra: Array<{ entry: OfflineIndexFile; site: string }> = [];
  for (const file of files) {
    const id = idOf(file);
    const knownIndex = listed.get(id);
    if (knownIndex !== undefined) {
      const known = (patchedBase ?? base.files)[knownIndex]!;
      if (known.kind === "video" && known.duration === undefined && file.seconds && file.seconds > 0) {
        patchedBase ??= base.files.slice();
        patchedBase[knownIndex] = { ...known, duration: file.seconds };
      }
      continue;
    }
    const entry = entryOf(file);
    if (entry) extra.push({ entry, site: file.site });
  }
  phoneOnly = new Set(extra.map(({ entry }) => entry.id));
  if (extra.length === 0 && !patchedBase) return listing;

  const baseFiles = patchedBase ?? base.files;
  if (extra.length === 0) return { ...base, files: baseFiles };

  const accounts = new Map<string, OfflineIndexAccount>(base.accounts.map((account) => [account.folder, account]));
  for (const { entry, site } of extra) {
    const account = accounts.get(entry.account) ?? {
      folder: entry.account,
      site: siteOfFile(site),
      layout: "byType" as const,
      imageCount: 0,
      videoCount: 0,
      totalBytes: 0,
    };
    accounts.set(entry.account, {
      ...account,
      imageCount: account.imageCount + (entry.kind === "image" ? 1 : 0),
      videoCount: account.videoCount + (entry.kind === "video" ? 1 : 0),
      totalBytes: account.totalBytes + entry.size,
    });
  }
  return { ...base, accounts: [...accounts.values()], files: [...baseFiles, ...extra.map(({ entry }) => entry)] };
}

/** This phone has its own copy of every one of these. */
export const allHere = (files: readonly Pick<OfflineIndexFile, "id">[]): boolean => files.length > 0 && files.every((file) => held.has(file.id));

/** Where a delete of these files reaches, and what is said first. Files on the PC need it there. */
export interface DeletePlan {
  /** Deleted on the PC, into its Recycle Bin. */
  onPc: OfflineIndexFile[];
  /** The phone's own originals that go, for good. */
  onPhone: OfflineIndexFile[];
}

/** `reachesPc` is false where only this phone's own copies can go: away from a PC that doesn't let this phone delete. */
export function deletePlan(files: readonly OfflineIndexFile[], reachesPc: boolean): DeletePlan {
  return {
    onPc: !reachesPc ? [] : files.filter((file) => !phoneOnly.has(file.id)),
    onPhone: files.filter((file) => held.has(file.id)),
  };
}

/** What a delete does, in words. `later`: the PC is away and does its part once it is back. */
export function deleteWords({ onPc, onPhone }: DeletePlan, { reachesPc, later: waits }: { reachesPc: boolean; later: boolean }): string {
  const one = onPc.length + onPhone.length === 1 || (onPc.length === 1 && onPhone.length === 1);
  const later = `A later update won't download ${one ? "it" : "them"} again.`;
  if (onPc.length > 0) {
    const when = waits ? " as soon as it's back" : "";
    const bin = one
      ? `It moves to the Recycle Bin on the PC${when}, so you can restore it there.`
      : `They move to the Recycle Bin on the PC${when}, so you can restore them there.`;
    const unsent = onPhone.filter((file) => phoneOnly.has(file.id)).length;
    const gone = unsent > 0 ? ` ${unsent === 1 ? "One is" : `${unsent} are`} only on this phone and can't be brought back.` : "";
    return `${bin}${gone} ${later}`;
  }
  const stay = !reachesPc && onPhone.every((file) => !phoneOnly.has(file.id));
  if (stay) return `Only the ${one ? "copy" : "copies"} on this phone ${one ? "is" : "are"} deleted. Your PC keeps ${one ? "its own" : "its own copies"}.`;
  return `${one ? "It is" : "They are"} deleted from this phone for good. ${later}`;
}

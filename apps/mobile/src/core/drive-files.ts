/** What is on the user's Google Drive, laid over the library while the PC can't be reached (ADR-37). */
import { isDriveSyncableFile } from "@grabberx/shared/lib/drive";
import { DRIVE_FOLDER_MIME, isSealedItem, plainFacts, sealedAccountOf, sealedFileOf, sealedSize } from "@grabberx/shared/lib/drive-remote";
import type { DriveRemoteItem } from "@grabberx/shared/lib/drive-remote";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import type { OfflineIndexAccount, OfflineIndexFile } from "@grabberx/shared/lib/offline";
import type { Listing } from "./listing";

/** An item as the native side hands it over: an encrypted one with its record opened, or `locked`. */
export type NativeDriveItem = DriveRemoteItem & { parents?: string[]; record?: unknown; locked?: boolean };

export type DriveProblem = "expired" | "limited" | "offline" | "failed";

export type NativeDrivePage = { files?: NativeDriveItem[]; nextPageToken?: string; error?: undefined } | { error: DriveProblem };

export type NativeDriveStart = { token: string; error?: undefined } | { error: DriveProblem };

/** One change: the item as it is now, or `removed` when this phone can't see it any more. */
export interface NativeDriveChange {
  fileId: string;
  removed?: boolean;
  file?: NativeDriveItem & { trashed?: boolean };
}

/** "stale" when Google no longer knows where the last look ended, so the whole list is read again. */
export type NativeDriveChanges =
  | { changes?: NativeDriveChange[]; nextPageToken?: string; newStartPageToken?: string; error?: undefined }
  | { error: DriveProblem | "stale" };

export interface DriveFile {
  fileId: string;
  account: string;
  /** Inside the account. */
  path: string;
  size: number;
  mtime: number;
  kind: "image" | "video";
  width?: number;
  height?: number;
  duration?: number;
  /** For an encrypted copy: the key's id, the salt, and the lengths of a block and of the thumbnail. */
  sealed?: { key: string; salt: string; block: number; thumb: number };
}

/** The rules of the PC's `parseRelativePath`: nothing hidden, nothing that climbs out, no "%". */
const usableName = (name: string) => name !== "" && !name.startsWith(".") && !/[\\/%\0]/.test(name);

const usablePath = (path: string) => path !== "" && !/[\\%\0]|^[/.]|\/[/.]|\/$/.test(path);

/**
 * The files grabberX keeps under `rootFolderId`, one for each path. `hidden` are the ones deleted on the PC, which never
 * deletes on Drive.
 */
export function driveFilesOf(items: readonly NativeDriveItem[], rootFolderId: string, hidden: readonly string[]): DriveFile[] {
  const folders = new Map(items.filter((item) => item.mimeType === DRIVE_FOLDER_MIME).map((item) => [item.id, item]));
  const gone = new Set(hidden.map((id) => id.toLowerCase()));

  /** The account a folder belongs to and the path inside it, or null for anything not under the root. */
  const places = new Map<string, { account: string; prefix: string } | null>();
  function placeOf(folderId: string | undefined, depth = 0): { account: string; prefix: string } | null {
    if (!folderId || depth > 8) return null;
    const known = places.get(folderId);
    if (known !== undefined) return known;
    const folder = folders.get(folderId);
    let place: { account: string; prefix: string } | null = null;
    if (folder?.parents?.[0] === rootFolderId) {
      const account = isSealedItem(folder) ? sealedAccountOf(folder.record) : folder.name;
      if (account && usableName(account)) place = { account, prefix: "" };
    } else if (folder && usableName(folder.name)) {
      const parent = placeOf(folder.parents?.[0], depth + 1);
      if (parent) place = { account: parent.account, prefix: `${parent.prefix}${folder.name}/` };
    }
    places.set(folderId, place);
    return place;
  }

  const files = new Map<string, DriveFile>();
  for (const item of items) {
    if (item.mimeType === DRIVE_FOLDER_MIME || item.locked) continue;
    const place = placeOf(item.parents?.[0]);
    const file = place && fileOf(item, place);
    if (!file || !usablePath(file.path)) continue;
    const id = `${file.account}/${file.path}`.toLowerCase();
    if (gone.has(id)) continue;
    // Of two copies the newest, and of two alike the encrypted one, as on the PC.
    const other = files.get(id);
    if (other && (other.mtime - file.mtime || Number(Boolean(other.sealed)) - Number(Boolean(file.sealed))) > 0) continue;
    files.set(id, file);
  }
  return [...files.values()];
}

/**
 * The items after `changes`, in the order Google gave them: removed and trashed ones taken out, the rest put in or
 * replaced. The same object when nothing changed.
 */
export function applyDriveChanges(items: readonly NativeDriveItem[], changes: readonly NativeDriveChange[]): readonly NativeDriveItem[] {
  if (changes.length === 0) return items;
  const byId = new Map(items.map((item) => [item.id, item]));
  for (const change of changes) {
    const file = change.file;
    if (change.removed || !file || file.trashed) byId.delete(change.fileId);
    else {
      const { trashed: _trashed, ...kept } = file;
      byId.set(change.fileId, kept);
    }
  }
  return [...byId.values()];
}

/** `files` without those deleted on the PC since. */
export function withoutHidden(files: readonly DriveFile[], hidden: readonly string[]): readonly DriveFile[] {
  const gone = new Set(hidden.map((id) => id.toLowerCase()));
  const left = files.filter((file) => !gone.has(`${file.account}/${file.path}`.toLowerCase()));
  return left.length === files.length ? files : left;
}

function fileOf(item: NativeDriveItem, { account, prefix }: { account: string; prefix: string }): DriveFile | null {
  const properties = item.appProperties ?? {};
  if (!isSealedItem(item)) {
    const kind = isDriveSyncableFile(item.name) ? mediaKindOf(item.name) : null;
    if (!kind) return null;
    const { size, mtimeMs, width, height, duration } = plainFacts(item);
    const path = properties.gatherPath || `${prefix}${item.name}`;
    return { fileId: item.id, account, path, size, mtime: Math.floor(mtimeMs), kind, ...picture(width, height, duration) };
  }
  const record = sealedFileOf(item.record);
  const { gbxKey: key, gbxSalt: salt } = properties;
  if (!record || !key || !salt) return null;
  const { p, s, m, t, b, w, h, d } = record;
  // A copy cut short or padded can't be opened.
  if (item.size !== undefined && Number(item.size) !== sealedSize({ size: s, thumbBytes: t, blockBytes: b })) return null;
  const name = p.slice(p.lastIndexOf("/") + 1);
  const kind = isDriveSyncableFile(name) ? mediaKindOf(name) : null;
  if (!kind) return null;
  const sealed = { key, salt, block: b, thumb: t };
  return { fileId: item.id, account, path: p, size: s, mtime: Math.floor(m), kind, ...picture(w, h, d), sealed };
}

const picture = (width?: number, height?: number, duration?: number) => ({
  ...(width && height ? { width, height } : {}),
  ...(duration !== undefined ? { duration } : {}),
});

export interface DriveCopy {
  /** Addresses of this app's own `DriveProvider`, which only its players can open. */
  uri: string;
  /** Null when the encrypted copy carries no small picture. */
  thumb: string | null;
  /** Whether the file itself may stand in for a thumbnail that couldn't be had: a plain copy, whose preview Google may lack. */
  wholeAsThumb: boolean;
}

let onDrive: ReadonlyMap<string, DriveFile> = new Map();
let provider = "";
/** The addresses made so far. Only the files on screen need one, not every file there is. */
let addresses = new Map<string, DriveCopy>();

function setOnDrive(files: ReadonlyMap<string, DriveFile>, authority: string) {
  onDrive = files;
  provider = authority;
  addresses = new Map();
}

/** Where a file can be read from Google Drive. Null while the PC is in reach, which then has it nearer. */
export function driveCopyOf(id: string): DriveCopy | null {
  const known = addresses.get(id);
  if (known) return known;
  const file = onDrive.get(id);
  if (!file) return null;
  const copy = copyOf(file, provider);
  addresses.set(id, copy);
  return copy;
}

function copyOf(file: DriveFile, authority: string): DriveCopy {
  const query = new URLSearchParams({ s: String(file.size) });
  const { sealed } = file;
  if (sealed) {
    query.set("k", sealed.key);
    query.set("r", sealed.salt);
    query.set("b", String(sealed.block));
    query.set("t", String(sealed.thumb));
  }
  const name = file.path.slice(file.path.lastIndexOf("/") + 1);
  const at = (place: "file" | "thumb") => `content://${authority}/${place}/${encodeURIComponent(file.fileId)}/${encodeURIComponent(name)}?${query.toString()}`;
  return { uri: at("file"), thumb: sealed?.thumb === 0 ? null : at("thumb"), wholeAsThumb: !sealed || sealed.thumb === 0 };
}

/** Where the small pictures of these few files are on Google Drive, whether the PC is in reach or not. */
export function driveThumbsOf(files: readonly OfflineIndexFile[], held: readonly DriveFile[], authority: string): ReadonlyMap<string, string> {
  const wanted = new Map(files.map((file) => [file.id.toLowerCase(), file]));
  const found = new Map<string, string>();
  for (const each of held) {
    const file = wanted.get(`${each.account}/${each.path}`.toLowerCase());
    const thumb = file?.size === each.size ? copyOf(each, authority).thumb : null;
    if (file && thumb) found.set(file.id, thumb);
  }
  return found;
}

/**
 * Whether the phone goes by what is on Google Drive: while the PC can't be reached, and from the start of the app until
 * the PC first answers when it couldn't be reached last time. That spares the wait for the PC's address to time out.
 */
export function readsDrive({ unreachable, answered, failed, lastAway }: { unreachable: boolean; answered: boolean; failed: boolean; lastAway: boolean }): boolean {
  return unreachable || (lastAway && !answered && !failed);
}

const EMPTY: Listing = { version: "drive", fetchedAt: 0, accounts: [], files: [] };

/**
 * The library with what is only on Drive in it, and `driveCopyOf` knowing the rest. `files` is null while the PC is in
 * reach or this phone may not read Drive; the list then comes back as it was. Without internet (`readable` false) the
 * files are still listed, as some may be kept on this phone, but none can be read from Drive.
 */
export function mergeDriveFiles(listing: Listing | null, files: readonly DriveFile[] | null, authority: string, readable = true): Listing | null {
  if (!files || files.length === 0) {
    setOnDrive(new Map(), authority);
    return listing;
  }
  const base = listing ?? EMPTY;
  const exact = new Map<string, number>();
  for (let i = 0; i < base.files.length; i++) {
    exact.set(base.files[i]!.id, i);
  }
  // Built only if a file misses an exact-case lookup, which spares tens of thousands of lowercase allocations on startup.
  let listedLower: Map<string, number> | null = null;
  let accounts: Map<string, OfflineIndexAccount> | null = null;
  let patchedBase: OfflineIndexFile[] | null = null;
  const copies = new Map<string, DriveFile>();
  const extra: OfflineIndexFile[] = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    const rawId = `${file.account}/${file.path}`;
    let knownIndex = exact.get(rawId);
    if (knownIndex === undefined) {
      if (!listedLower) {
        listedLower = new Map();
        for (let j = 0; j < base.files.length; j++) {
          listedLower.set(base.files[j]!.id.toLowerCase(), j);
        }
      }
      knownIndex = listedLower.get(rawId.toLowerCase());
    }
    if (knownIndex !== undefined) {
      const known = (patchedBase ?? base.files)[knownIndex]!;
      // Another size is another file under the same name.
      if (known.size === file.size) {
        copies.set(known.id, file);
        if (known.kind === "video" && known.duration === undefined && file.duration !== undefined) {
          patchedBase ??= base.files.slice();
          patchedBase[knownIndex] = { ...known, duration: file.duration };
        }
      }
      continue;
    }
    // Windows takes "Alice" and "alice" for one folder, so Drive's spelling gives way to the library's.
    accounts ??= new Map<string, OfflineIndexAccount>(base.accounts.map((account) => [account.folder.toLowerCase(), account]));
    const key = file.account.toLowerCase();
    const account = accounts.get(key) ?? { folder: file.account, layout: "byType" as const, imageCount: 0, videoCount: 0, totalBytes: 0 };
    accounts.set(key, {
      ...account,
      imageCount: account.imageCount + (file.kind === "image" ? 1 : 0),
      videoCount: account.videoCount + (file.kind === "video" ? 1 : 0),
      totalBytes: account.totalBytes + file.size,
    });
    const cut = file.path.lastIndexOf("/");
    const id = `${account.folder}/${file.path}`;
    copies.set(id, file);
    extra.push({
      id,
      account: account.folder,
      folder: cut < 0 ? "" : file.path.slice(0, cut),
      filename: file.path.slice(cut + 1),
      kind: file.kind,
      size: file.size,
      mtime: file.mtime,
      v: `${file.size.toString(16)}-${file.mtime.toString(16)}`,
      ...picture(file.width, file.height, file.duration),
    });
  }
  setOnDrive(readable ? copies : new Map(), authority);
  if (extra.length === 0 && !patchedBase) return listing;
  const baseFiles = patchedBase ?? base.files;
  return {
    ...base,
    accounts: accounts ? [...accounts.values()] : base.accounts,
    files: extra.length > 0 ? [...baseFiles, ...extra] : baseFiles,
  };
}

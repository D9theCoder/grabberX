/** What each account keeps on this phone: the originals it downloaded itself, and the files it keeps by choice. */
import { formatCount } from "@grabberx/shared/lib/format";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { counted } from "./look";

export interface AccountOnPhone {
  folder: string;
  /** Originals this phone downloaded that the PC has too, so they can go from here without being lost. */
  backedUp: OfflineIndexFile[];
  backedUpBytes: number;
  /** Originals only this phone has. */
  only: OfflineIndexFile[];
  onlyBytes: number;
  /** Files this phone keeps by choice. */
  kept: OfflineIndexFile[];
  keptBytes: number;
  /** All of it together. */
  files: number;
  bytes: number;
}

export interface OnPhoneLookups {
  /** The size of the phone's own original of a file, when it downloaded one. */
  original: (file: OfflineIndexFile) => number | null;
  isPhoneOnly: (file: OfflineIndexFile) => boolean;
  /** The size of the file kept here by choice, when it is. */
  kept: (file: OfflineIndexFile) => number | null;
}

/** Every account with something on this phone, the largest first. */
export function accountsOnPhone(files: readonly OfflineIndexFile[], look: OnPhoneLookups): AccountOnPhone[] {
  const byFolder = new Map<string, AccountOnPhone>();
  const of = (folder: string) => {
    let account = byFolder.get(folder);
    if (!account) {
      account = { folder, backedUp: [], backedUpBytes: 0, only: [], onlyBytes: 0, kept: [], keptBytes: 0, files: 0, bytes: 0 };
      byFolder.set(folder, account);
    }
    return account;
  };
  for (const file of files) {
    const original = look.original(file);
    // A file the phone downloaded itself is shown from its original, so a kept file it also has is counted with it.
    if (original !== null) {
      const account = of(file.account);
      if (look.isPhoneOnly(file)) {
        account.only.push(file);
        account.onlyBytes += original;
      } else {
        account.backedUp.push(file);
        account.backedUpBytes += original;
      }
      account.files += 1;
      account.bytes += original;
    }
    const kept = look.kept(file);
    if (kept !== null) {
      const account = of(file.account);
      account.kept.push(file);
      account.keptBytes += kept;
      account.bytes += kept;
      if (original === null) account.files += 1;
    }
  }
  return [...byFolder.values()].sort((a, b) => b.bytes - a.bytes || a.folder.localeCompare(b.folder));
}

/** One line on what an account keeps here, such as "12 files downloaded here, 340 kept". */
export function onPhoneSummary(account: AccountOnPhone): string {
  const downloaded = account.backedUp.length + account.only.length;
  const parts = [
    downloaded > 0 ? `${counted(downloaded, "file")} downloaded here` : null,
    account.kept.length > 0 ? `${formatCount(account.kept.length)} kept` : null,
  ];
  return parts.filter(Boolean).join(", ");
}

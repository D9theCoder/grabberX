import { offlineRelPath } from "@grabberx/shared/lib/offline";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { isSinglesFolder } from "@grabberx/shared/lib/singles";

/** The websites the files here came from, by name. */
export function websitesOf(known: Readonly<Record<string, string>> | undefined, files: readonly OfflineIndexFile[]): string[] {
  if (!known) return [];
  return [...new Set(files.flatMap((file) => known[offlineRelPath(file.folder, file.filename)] || []))].sort();
}

interface OwnFile {
  folder: string;
  path: string;
  size: number;
  sent: 0 | 1 | 2;
}

/**
 * This phone's own files that the PC moved to Singles once it had them, by the folder they are in here. The PC no longer
 * lists that folder, so without the move they would show as an account that is only on this phone.
 */
export function movedToSingles(own: readonly OwnFile[], listed: readonly OfflineIndexFile[]): Map<string, OfflineIndexFile[]> {
  const moved = new Map<string, OfflineIndexFile[]>();
  const singles = new Map(listed.flatMap((file) => (isSinglesFolder(file.account) ? [[`${offlineRelPath(file.folder, file.filename)} ${file.size}`.toLowerCase(), file] as const] : [])));
  if (singles.size === 0) return moved;
  const onPc = new Set(listed.map((file) => file.account.toLowerCase()));
  for (const { folder, path, size, sent } of own) {
    if (sent !== 1 || onPc.has(folder.toLowerCase())) continue;
    const file = singles.get(`${path} ${size}`.toLowerCase());
    if (file) moved.set(folder, [...(moved.get(folder) ?? []), file]);
  }
  return moved;
}

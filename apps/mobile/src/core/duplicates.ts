import type { DuplicateScan, Fingerprinted } from "@grabberx/shared/lib/duplicates";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";

/** The PC's duplicate finder as the phone shows it. Pure. */

const files = (count: number) => `${formatCount(count)} ${count === 1 ? "file" : "files"}`;

/** The line under the title, the same as the PC's. */
export function scanLine(scan: DuplicateScan): string {
  if (scan.state === "idle") return "Finds files saved more than once, and photos and videos saved again at another size or quality, in every account on your PC.";
  if (scan.state === "running") return scan.total === 0 ? "Listing the library…" : `Checking ${formatCount(scan.done)} of ${files(scan.total)}…`;
  if (scan.state === "failed") return scan.error;
  const spare = scan.groups.reduce((sum, group) => sum + group.spare, 0);
  if (scan.groups.length === 0) return `No duplicates among ${files(scan.files)}.`;
  return `${formatCount(scan.groups.length)} ${scan.groups.length === 1 ? "group" : "groups"} among ${files(scan.files)}. Deleting the spares frees ${formatBytes(spare)}.`;
}

/** The file as the gallery knows it: the listing's entry when the phone has one, else made from what the PC found. */
export function asIndexFile(file: Fingerprinted, listed: ReadonlyMap<string, OfflineIndexFile>): OfflineIndexFile {
  const known = listed.get(file.id);
  if (known) return known;
  const slash = file.path.lastIndexOf("/");
  return {
    id: file.id,
    account: file.account,
    folder: slash < 0 ? "" : file.path.slice(0, slash),
    filename: file.path.slice(slash + 1),
    kind: file.kind,
    size: file.size,
    mtime: file.addedAt,
    // Only a cache key here: the PC serves a thumbnail by its path.
    v: `${file.size.toString(16)}-${file.addedAt.toString(16)}`,
    ...(file.width && file.height ? { width: file.width, height: file.height } : {}),
  };
}


/** What the PC found once, by what is in the library now: a copy that is gone or changed since can't be the one to keep. */
export function stillThere(scan: DuplicateScan | undefined, listed: ReadonlyMap<string, OfflineIndexFile>): DuplicateScan | undefined {
  if (scan?.state !== "done") return undefined;
  const groups = scan.groups
    .map((group) => {
      const files = group.files.filter((file) => listed.get(file.id)?.size === file.size);
      return { ...group, files, spare: files.slice(1).reduce((sum, file) => sum + file.size, 0) };
    })
    .filter((group) => group.files.length > 1);
  return { ...scan, groups };
}

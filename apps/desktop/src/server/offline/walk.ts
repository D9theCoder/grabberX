import "server-only";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import type { MediaFile } from "@grabberx/shared/lib/media-types";
import { compareNames } from "@grabberx/shared/lib/post-info";
import { parseRelativePath, statAll } from "@/server/media";

export interface MediaDir {
  /** Account-relative, "" for the account folder itself. */
  relFolder: string;
  dir: string;
  /** Newest first. */
  files: MediaFile[];
}

/** A name the media routes can serve: no dot files or folders, nothing Windows treats specially, no "%". */
export function isMediaName(name: string): boolean {
  try {
    return parseRelativePath(name).length === 1;
  } catch {
    return false;
  }
}

/** Every folder under an account that holds media, with its files. Links are skipped; a missing folder is empty. */
export async function walkMedia(accountDir: string, relFolder = "", found: MediaDir[] = []): Promise<MediaDir[]> {
  const dir = relFolder ? join(/*turbopackIgnore: true*/ accountDir, ...relFolder.split("/")) : accountDir;
  const entries = (await readdir(/*turbopackIgnore: true*/ dir, { withFileTypes: true }).catch(() => [])).filter((entry) => isMediaName(entry.name));
  const media = entries.flatMap((entry) => {
    const kind = entry.isFile() ? mediaKindOf(entry.name) : null;
    return kind ? [{ name: entry.name, kind }] : [];
  });
  const stats = await statAll(media.map((file) => join(/*turbopackIgnore: true*/ dir, file.name)));
  const files = media.flatMap((file, index) => {
    const info = stats[index];
    return info?.isFile() ? [{ ...file, size: info.size, mtimeMs: info.mtimeMs }] : [];
  });
  if (files.length > 0) found.push({ relFolder, dir, files: files.sort((a, b) => compareNames(b.name, a.name)) });
  for (const name of entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort(compareNames)) {
    await walkMedia(accountDir, relFolder ? `${relFolder}/${name}` : name, found);
  }
  return found;
}

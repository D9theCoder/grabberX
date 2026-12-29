import "server-only";
import { lstat, readFile } from "node:fs/promises";
import { metadataPathOf, METADATA_MAX_BYTES, postMetadataFromJson } from "@grabberx/shared/lib/post-metadata";
import type { PostMetadata } from "@grabberx/shared/lib/post-metadata";
import { toldOf } from "@/server/caption-index";
import { statMediaFile } from "@/server/media";

/**
 * What is known about a media file's post: from the metadata file gallery-dl saved beside it (**Save metadata**), else from
 * what its download noted down. Null when nothing is, or it can't be read. A link in place of the file is not followed.
 */
export async function postMetadataFor(account: string, path: string): Promise<PostMetadata | null> {
  try {
    const { full } = await statMediaFile(account, path);
    return (await besideIt(full).catch(() => null)) ?? (await toldOf(account, path));
  } catch {
    return null;
  }
}

async function besideIt(full: string): Promise<PostMetadata | null> {
  const sidecar = metadataPathOf(full);
  const info = await lstat(sidecar).catch(() => null);
  if (!info?.isFile() || info.size > METADATA_MAX_BYTES) return null;
  return postMetadataFromJson(await readFile(sidecar, "utf8"));
}

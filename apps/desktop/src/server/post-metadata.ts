import "server-only";
import { lstat, readFile } from "node:fs/promises";
import { metadataPathOf, METADATA_MAX_BYTES, postMetadataFromJson } from "@grabberx/shared/lib/post-metadata";
import type { PostMetadata } from "@grabberx/shared/lib/post-metadata";
import { statMediaFile } from "@/server/media";

/**
 * What the post's metadata file says about a media file, when gallery-dl saved one beside it (**Save metadata**).
 * Null when there is none, or it can't be read. A link in place of the file is not followed.
 */
export async function postMetadataFor(account: string, path: string): Promise<PostMetadata | null> {
  try {
    const { full } = await statMediaFile(account, path);
    const sidecar = metadataPathOf(full);
    const info = await lstat(sidecar).catch(() => null);
    if (!info?.isFile() || info.size > METADATA_MAX_BYTES) return null;
    return postMetadataFromJson(await readFile(sidecar, "utf8"));
  } catch {
    return null;
  }
}

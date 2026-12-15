import "server-only";
import { statfs } from "node:fs/promises";

const GB = 1024 ** 3;

/** Free space on the disk that holds `dir`, in GB, or null when the disk doesn't say (a network share may not). */
export async function freeGB(dir: string): Promise<number | null> {
  try {
    const { bavail, bsize, blocks } = await statfs(dir);
    return blocks > 0 ? (bavail * bsize) / GB : null;
  } catch {
    return null;
  }
}

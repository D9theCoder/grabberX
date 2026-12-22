import "server-only";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { PageReader } from "@grabberx/shared/lib/command";
import { devRoot } from "@/server/dev-root";
import { envExtractors, isPackaged } from "@/server/env";
import { findFfmpeg } from "@/server/video-poster";

/** What reads a page of a site gallery-dl doesn't know (ADR-42), or null when this install lacks it. */
export async function findPageReader(): Promise<PageReader | null> {
  const extractors = envExtractors() ?? (isPackaged() ? null : join(/*turbopackIgnore: true*/ devRoot(), "scripts", "extractors"));
  if (!extractors || !existsSync(/*turbopackIgnore: true*/ extractors)) return null;
  const ffmpeg = await findFfmpeg();
  // yt-dlp takes a path only. Without one it saves the best file that needs no joining.
  return { extractors, ...(ffmpeg && isAbsolute(ffmpeg) ? { ffmpeg } : {}) };
}

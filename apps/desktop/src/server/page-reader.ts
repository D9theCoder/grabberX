import "server-only";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { PageReader } from "@grabberx/shared/lib/command";
import { devRoot } from "@/server/dev-root";
import { envExtractors, isPackaged } from "@/server/env";
import { findFfmpeg } from "@/server/video-poster";

/** The Firefox whose cookies gallery-dl takes: the one used last. Undefined when there is none. */
export async function findFirefox(profiles = join(process.env.APPDATA ?? "", "Mozilla", "Firefox", "Profiles")): Promise<PageReader["firefox"]> {
  try {
    const found = await Promise.all(
      (await readdir(/*turbopackIgnore: true*/ profiles)).map(async (name) => {
        const used = await stat(/*turbopackIgnore: true*/ join(profiles, name, "cookies.sqlite")).catch(() => null);
        return used && { folder: join(profiles, name), at: used.mtimeMs };
      }),
    );
    const [last] = found.filter((profile) => profile !== null).sort((a, b) => b.at - a.at);
    if (!last) return undefined;
    const major = /^LastVersion=(\d+)\./m.exec(await readFile(/*turbopackIgnore: true*/ join(last.folder, "compatibility.ini"), "utf8"))?.[1];
    return major ? { name: `Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:${major}.0) Gecko/20100101 Firefox/${major}.0`, profile: last.folder } : undefined;
  } catch {
    return undefined;
  }
}

/** What reads a page of a site gallery-dl doesn't know (ADR-42), or null when this install lacks it. */
export async function findPageReader(): Promise<PageReader | null> {
  const extractors = envExtractors() ?? (isPackaged() ? null : join(/*turbopackIgnore: true*/ devRoot(), "scripts", "extractors"));
  if (!extractors || !existsSync(/*turbopackIgnore: true*/ extractors)) return null;
  const [ffmpeg, firefox] = await Promise.all([findFfmpeg(), findFirefox()]);
  // yt-dlp takes a path only. Without one it saves the best file that needs no joining.
  return { extractors, ...(ffmpeg && isAbsolute(ffmpeg) ? { ffmpeg } : {}), ...(firefox ? { firefox } : {}) };
}

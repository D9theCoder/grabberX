import "server-only";
import { stat } from "node:fs/promises";
import { listsPhotosFirst } from "@grabberx/shared/lib/gallery-dl-version";
import type { Settings } from "@grabberx/shared/lib/spec";
import { collect } from "@/server/runner";

export interface ExeResult {
  code: number | null;
  output: string;
  timedOut: boolean;
  spawnError?: string;
}

/** Runs gallery-dl once and collects what it printed. Used for --version and the update flags. */
export async function runGalleryDl(exe: string, args: string[], timeoutMs: number): Promise<ExeResult> {
  let output = "";
  const add = (chunk: Buffer): void => {
    output += chunk.toString("utf8");
  };
  const result = await collect(exe, args, { timeoutMs, onOut: add, onErr: add });
  return { ...result, output };
}

const VERSION_TIMEOUT_MS = 15_000;
const versions = new Map<string, string>();

/** The installed version, remembered until the exe changes: starting its bundled Python takes about a second. */
export async function installedVersion(exe: string): Promise<string | null> {
  const info = await stat(/*turbopackIgnore: true*/ exe).catch(() => null);
  const key = `${exe}|${info?.mtimeMs ?? ""}`;
  const known = versions.get(key);
  if (known) return known;
  const result = await runGalleryDl(exe, ["--version"], VERSION_TIMEOUT_MS);
  const version = result.code === 0 ? lastLine(result.output) : "";
  if (version === "") return null;
  versions.set(key, version);
  return version;
}

/** What `buildCommand` has to know, with what the gallery-dl in use needs. */
export async function commandSettings({ galleryDlPath, mediaRoot, cookies }: Settings): Promise<Pick<Settings, "mediaRoot" | "cookies"> & { photosFirst?: boolean }> {
  const photosFirst = listsPhotosFirst(await installedVersion(galleryDlPath).catch(() => null));
  return { mediaRoot, cookies, ...(photosFirst ? { photosFirst } : {}) };
}

/** The last non-empty line, which is where gallery-dl prints the verdict of --update-check and -U. */
export function lastLine(output: string): string {
  return output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1) ?? "";
}

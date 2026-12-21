import "server-only";
import { join } from "node:path";
import { PC_LIMITS } from "@grabberx/shared/lib/storage";
import { DerivativeCache, getDerivativeCache } from "@/server/offline/cache";
import { serial } from "@/server/pool";
import { gatherHome, readJson, writeJson } from "@/server/store";

/** Up to version 3 this file held the settings of the automatic offline copies (ADR-40). */
const VERSION = 4;
const DEFAULT_LIMIT_MB = 10_000;

const copiesFile = () => join(gatherHome(), "offline.json");
const writes = serial();

async function read(): Promise<{ current: boolean; limitMB: number; oldDir: string }> {
  const json = ((await readJson(copiesFile())) ?? {}) as { version?: unknown; pcCacheMB?: unknown; cacheDir?: unknown };
  const { minMB, maxMB } = PC_LIMITS.phoneCopies;
  const saved = json.pcCacheMB;
  const valid = typeof saved === "number" && Number.isInteger(saved) && saved >= minMB && saved <= maxMB;
  return {
    current: json.version === VERSION,
    limitMB: valid ? saved : DEFAULT_LIMIT_MB,
    oldDir: typeof json.cacheDir === "string" ? json.cacheDir.trim() : "",
  };
}

const save = (limitMB: number) => writeJson(copiesFile(), { version: VERSION, pcCacheMB: limitMB });

/** The room on this PC for the smaller copies phones ask for. */
export const getCopiesLimitMB = async (): Promise<number> => (await read()).limitMB;

export async function saveCopiesLimitMB(limitMB: number): Promise<void> {
  // Its own write would mark the old copies as dealt with.
  await retireAutomaticCopies();
  await writes(() => save(limitMB));
}

/**
 * Deletes the copies grabberX used to make for phones by itself, once, also from a folder the user chose for them. Only
 * files with grabberX's own names go; the limit stays.
 */
export function retireAutomaticCopies(): Promise<void> {
  return writes(async () => {
    const { current, limitMB, oldDir } = await read();
    if (current) return;
    if (oldDir) await new DerivativeCache(() => oldDir).clear();
    await getDerivativeCache().clear();
    await save(limitMB);
  });
}

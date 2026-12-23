import { readFile, rename, stat } from "node:fs/promises";
import type { Stats } from "node:fs";
import { globalSingleton } from "@/server/singleton";

const TRANSIENT_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * Windows refuses to rename over a file that another handle has open, even for a moment (a concurrent read,
 * antivirus, the search indexer). The same call succeeds a few milliseconds later, so retry briefly before
 * reporting a failure.
 */
export async function retryTransient<T>(
  action: () => Promise<T>,
  { attempts = 6, delayMs = 25 }: { attempts?: number; delayMs?: number } = {},
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await action();
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code === undefined || !TRANSIENT_CODES.has(code) || attempt === attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
    }
  }
  throw lastError;
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

const replacing = globalSingleton("fs.replacing", () => new Map<string, Promise<unknown>>());

/**
 * Puts `temp` in the place of `file`. It asks for about five seconds: a busy Windows was seen to refuse for almost one, and
 * what is written here (a run's last status, a setting) is written once.
 */
export async function replaceFile(temp: string, file: string): Promise<void> {
  const done = retryTransient(() => rename(temp, file), { attempts: 20 });
  const over = Promise.allSettled([replacing.get(file), done]);
  replacing.set(file, over);
  try {
    await done;
  } finally {
    if (replacing.get(file) === over) replacing.delete(file);
  }
}

/** While a file is replaced, Windows can say for up to half a second that there is none. So "none" counts only when no replacement is under way. */
async function lookAt<T>(file: string, look: () => Promise<T>): Promise<T> {
  for (let looks = 1; ; looks += 1) {
    try {
      return await retryTransient(look);
    } catch (error) {
      if (codeOf(error) !== "ENOENT" || looks === 5) throw error;
      const over = replacing.get(file);
      // It may have ended while this look failed, so the second look is always taken.
      if (!over && looks > 1) throw error;
      await over;
    }
  }
}

export const readText = (file: string): Promise<string> => lookAt(file, () => readFile(file, "utf8"));

/** Null when there is no such file. */
export const statOf = (file: string): Promise<Stats | null> => lookAt(file, () => stat(file)).catch(() => null);

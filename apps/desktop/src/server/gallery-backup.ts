import "server-only";
import { copyFile, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { gatherHome } from "@/server/store";

/**
 * Copies of `gallery.json` in `backups/`: one for each day it changed, made before that day's first change. Favorites
 * and albums are made by hand and exist nowhere else.
 */

const KEEP = 14;
const NAME = /^gallery-\d{4}-\d{2}-\d{2}\.json$/;

export const backupsDir = () => join(gatherHome(), "backups");
const dayOf = (date: Date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-");

/** The newest first. */
async function copies(): Promise<string[]> {
  const names = await readdir(backupsDir()).catch(() => []);
  return names.filter((name) => NAME.test(name)).sort().reverse();
}

let copiedOn = "";

/** Best effort: a change the user made is never refused because its copy could not be made. */
export async function keepDailyCopy(file: string, now = new Date()): Promise<void> {
  const day = `${file}|${dayOf(now)}`;
  if (copiedOn === day) return;
  copiedOn = day;
  try {
    await mkdir(backupsDir(), { recursive: true });
    const name = `gallery-${dayOf(now)}.json`;
    if ((await copies()).includes(name)) return;
    await copyFile(file, join(backupsDir(), name));
    for (const old of (await copies()).slice(KEEP)) await rm(join(backupsDir(), old), { force: true });
  } catch (error) {
    console.warn("grabberX: could not keep a copy of gallery.json.", error);
  }
}

/** The newest copy `read` accepts. */
export async function newestCopy<T>(read: (text: string) => T | null): Promise<T | null> {
  for (const name of await copies()) {
    const found = read(await readFile(join(backupsDir(), name), "utf8").catch(() => ""));
    if (found !== null) return found;
  }
  return null;
}

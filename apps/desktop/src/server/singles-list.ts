import "server-only";
import { join } from "node:path";
import { singleTitle, siteNameOf } from "@grabberx/shared/lib/singles";
import type { SingleInfo } from "@grabberx/shared/lib/singles";
import { serial } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, readJsonFile, writeJson } from "@/server/store";

/** The link each file in Singles came from (`singles.json`). Run records can't tell for good: the history is pruned. */
const listFile = () => join(gatherHome(), "singles.json");
const writes = globalSingleton("singles.writes", serial);

async function read(toSave = false): Promise<Map<string, string>> {
  const found = await readJsonFile(listFile());
  // Saved over a list that is only locked just now, the new link would be the only one left.
  if (toSave && found.kind === "busy") throw found.error;
  const json = (found.kind === "ok" ? found.value : undefined) as { files?: unknown } | null | undefined;
  const files = typeof json?.files === "object" && json.files !== null ? Object.entries(json.files) : [];
  return new Map(files.filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

/** Whether Singles is grabberX's: a folder of that name may be an account's from before. */
export const hasSingles = async (): Promise<boolean> => (await read()).size > 0;

/** The link gave a file that is in Singles, so downloading it again belongs there: its archive knows the file. */
export async function isKnownSingle(url: string): Promise<boolean> {
  return [...(await read()).values()].includes(url);
}

export function rememberSingle(path: string, url: string): Promise<void> {
  return writes(async () => {
    const files = await read(true);
    files.set(path, url);
    await writeJson(listFile(), { version: 1, files: Object.fromEntries(files) });
  });
}

export async function singlesInfo(): Promise<Record<string, SingleInfo>> {
  return Object.fromEntries([...(await read())].map(([path, url]) => [path, { title: singleTitle(path.slice(path.lastIndexOf("/") + 1)), site: siteNameOf(url) }]));
}

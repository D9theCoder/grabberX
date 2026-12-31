import "server-only";
import { join } from "node:path";
import type { QueuedOutcome } from "@grabberx/shared/lib/queued-changes";
import { folderKey } from "@/lib/update-spec";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, readJson, writeJson } from "@/server/store";

/**
 * What phones that were away have to hear of when they are back: what became of the changes they queued (ADR-60), and which
 * folders got another name meanwhile, for files they still send under the old one.
 */

interface Kept {
  outcomes: { phone: string; id: string; outcome: QueuedOutcome }[];
  renames: { from: string; to: string; at: number }[];
}
/** Far more than a phone queues before it hears back. */
const OUTCOMES_KEPT = 500;
const RENAMES_KEPT = 500;
const RENAMED_FOR_MS = 60 * 24 * 3600_000;

const file = () => join(gatherHome(), "phone-changes.json");
const shared = () => globalSingleton("phone-changes", () => ({ line: Promise.resolve() as Promise<unknown> }));

async function read(): Promise<Kept> {
  const value = (await readJson(file())) as Partial<Kept> | undefined;
  return { outcomes: Array.isArray(value?.outcomes) ? value.outcomes : [], renames: Array.isArray(value?.renames) ? value.renames : [] };
}

function change(next: (kept: Kept) => Kept): Promise<void> {
  const job = shared().line.catch(() => {}).then(async () => writeJson(file(), next(await read()), { durable: true }));
  shared().line = job;
  return job;
}

export async function rememberedOutcome(phone: string, id: string): Promise<QueuedOutcome | null> {
  await shared().line.catch(() => {});
  return (await read()).outcomes.find((entry) => entry.phone === phone && entry.id === id)?.outcome ?? null;
}

export const rememberOutcome = (phone: string, id: string, outcome: QueuedOutcome): Promise<void> =>
  change((kept) => ({ ...kept, outcomes: [...kept.outcomes, { phone, id, outcome }].slice(-OUTCOMES_KEPT) }));

/** Any later rename goes on from here, and a folder that takes the old name again ends it (`nameNow` looks at the disk first). */
export const rememberRename = (from: string, to: string): Promise<void> =>
  change((kept) => ({ ...kept, renames: [...kept.renames.filter((entry) => folderKey(entry.from) !== folderKey(from)), { from, to, at: Date.now() }].slice(-RENAMES_KEPT) }));

/** What a folder that isn't here any more is called now. `isHere` says whether there is a folder by a name. */
export async function nameNow(folder: string, isHere: (folder: string) => Promise<boolean>): Promise<string> {
  if (await isHere(folder)) return folder;
  const { renames } = await read();
  let name = folder;
  for (const seen = new Set<string>(); !seen.has(folderKey(name)); ) {
    seen.add(folderKey(name));
    const next = renames.find((entry) => folderKey(entry.from) === folderKey(name) && Date.now() - entry.at < RENAMED_FOR_MS);
    if (!next) break;
    name = next.to;
    if (await isHere(name)) return name;
  }
  return folder;
}

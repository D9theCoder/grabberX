/** Keeps on the phone what the PC knows of how each picture looks, and compares with it while the PC is away. See `core/looks.ts`. */
import { unpackLooks } from "@grabberx/shared/lib/looks-file";
import type { AccountLooks } from "@grabberx/shared/lib/looks-file";
import type { SimilarAnswer } from "@grabberx/shared/lib/similar";
import { isUnmetered } from "../../modules/system";
import { fetchDuplicates, fetchLookStamps, looksSource } from "../core/api";
import type { Session } from "../core/api";
import { lookOfPath, withAccount } from "../core/looks";
import type { Alike } from "../core/looks";
import { keepAnswer } from "./kept-answers";
import { deleteLooksFile, downloadLooks, looksFile, looksStampsFile, readFileNow, writeFileSoon } from "./storage";

const SYNC_EVERY_MS = 30 * 60_000;
let syncedAt = 0;
/** Goes up at unpairing, so what was under way for that PC writes nothing. */
let pairing = 0;
let going: Promise<void> | null = null;

interface Kept {
  stamp: string;
  file: string;
}

const readKept = (): Record<string, Kept> => {
  try {
    const value: unknown = JSON.parse(readFileNow(looksStampsFile()) ?? "{}");
    const entries = typeof value === "object" && value !== null ? Object.entries(value as Record<string, Partial<Kept>>) : [];
    return Object.fromEntries(entries.filter((entry): entry is [string, Kept] => typeof entry[1]?.stamp === "string" && typeof entry[1].file === "string"));
  } catch {
    return {};
  }
};
const saveKept = (kept: Record<string, Kept>) => writeFileSoon(looksStampsFile(), JSON.stringify(kept));

/** With the PC there: what it found of duplicates, and the looks of the accounts where they changed. */
export function syncFinds(session: Session): Promise<void> {
  if (Date.now() - syncedAt < SYNC_EVERY_MS) return Promise.resolve();
  going ??= sync(session)
    .catch((error: unknown) => console.warn("Couldn't bring what the PC compared up to date.", error))
    .finally(() => {
      going = null;
    });
  return going;
}

async function sync(session: Session): Promise<void> {
  const started = pairing;
  syncedAt = Date.now();
  const scan = await fetchDuplicates(session);
  if (started !== pairing) return;
  if (scan?.state === "done") keepAnswer("duplicates", scan);
  // It can be a lot, so never over mobile data.
  if (isUnmetered() === false) return void (syncedAt = 0);
  const stamps = await fetchLookStamps(session);
  if (!stamps || started !== pairing) return;
  let kept = readKept();
  const known = new Set(stamps.map(([account]) => account));
  for (const [account, { file }] of Object.entries(kept)) {
    if (known.has(account)) continue;
    deleteLooksFile(file);
    const { [account]: _gone, ...left } = kept;
    kept = left;
    await saveKept(kept);
  }
  for (const [account, stamp] of stamps) {
    if (kept[account]?.stamp === stamp) continue;
    // Folders are one on Windows whatever their case.
    const file = `${account.toLowerCase()}.bin`;
    await downloadLooks(file, looksSource(session, account));
    if (started !== pairing) return;
    kept = { ...kept, [account]: { stamp, file } };
    // Each as soon as it is here, so a long first copy goes on where it was cut off.
    await saveKept(kept);
  }
}

async function readLooks(file: string): Promise<AccountLooks | null> {
  const at = looksFile(file);
  return at.exists ? unpackLooks(await at.bytes()) : null;
}

/** The files most like this one, by the phone's copy. Null while it has none. */
export async function similarOnPhone(account: string, path: string): Promise<SimilarAnswer | null> {
  const kept = readKept();
  if (Object.keys(kept).length === 0) return null;
  const progress = { running: false, done: 0, total: 0 };
  const own = kept[account] ? await readLooks(kept[account].file) : null;
  const look = own && lookOfPath(own, path);
  if (!look) return { files: [], progress, problem: "unreadable" };
  let found: Alike[] = [];
  for (const [name, { file }] of Object.entries(kept)) {
    // One at a time: all of them at once could be more than the app may hold.
    const theirs = name === account ? own : await readLooks(file).catch(() => null);
    if (theirs) found = withAccount(found, look, name, theirs, name === account ? path : null);
    // Taps and scrolling get their turn between two accounts.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { files: found.map(({ account: name, path: at }) => ({ account: name, path: at })), progress };
}

/** For unpairing; the files go with the rest of the pairing's. */
export function forgetLooks(): void {
  pairing += 1;
  syncedAt = 0;
}

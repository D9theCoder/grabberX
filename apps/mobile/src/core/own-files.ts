/** Photos and videos of the phone's own, copied into the PC's library (ADR-45). The PC's rules are in `server/own-files.ts`. */
import { formatCount } from "@grabberx/shared/lib/format";
import type { PhoneAccess, PhoneAction, PhonePermission } from "@grabberx/shared/lib/mobile-actions";
import { checkTyped, ownFolderProblem } from "@grabberx/shared/lib/own-files";
import type { TypedAccount } from "@grabberx/shared/lib/own-files";
import { addedMessage, addFiles, canAdd } from "@grabberx/shared/lib/own-upload";
import type { AddProgress, AddResult, OwnFile, OwnFileAnswer } from "@grabberx/shared/lib/own-upload";
import { ApiError } from "./api";
import type { ActionDone } from "./api";
import { needs, whyNotQueued } from "./runs";

/** Smaller than the PC takes, so that a slow line loses little to a cut, and the app holds little at a time. */
export const PHONE_PART_BYTES = 2 * 1024 * 1024;
/** The PC may be starting again, or the phone changing from one network to another. After this the rest isn't sent. */
export const GIVE_UP_MS = 10 * 60_000;
const LONGEST_WAIT_MS = 15_000;

export const TOO_OLD = "Your PC's grabberX is too old for this. Update it on the PC.";
/** Why files can't be added now; null when they can, also while the PC is away: then they wait on this phone. */
export const whyNotAdd = (away: boolean, access: PhoneAccess, mayDo: readonly PhonePermission[] | null): string | null => (away ? whyNotQueued(true, access, mayDo, "canAddFiles") : access.tooOldToAdd ? TOO_OLD : access.canAddFiles ? null : needs("canAddFiles"));

export interface PickedFile extends OwnFile {
  uri: string;
}

/** Android's words for the types the gallery shows, for a file whose name doesn't end in one. */
const EXTENSION: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "video/x-m4v": ".m4v",
};

interface Picked {
  uri: string;
  name: string;
  size?: number;
  mimeType?: string;
  lastModified: number;
}

/** Adds what was picked to what was there, once each. `left` is how many of them grabberX can't show. */
export function withPicked(files: readonly PickedFile[], picked: readonly Picked[]): { files: PickedFile[]; left: number } {
  const all = new Map(files.map((file) => [file.uri, file]));
  let left = 0;
  for (const { uri, name, size = 0, mimeType, lastModified } of picked) {
    const extension = EXTENSION[mimeType ?? ""];
    const file = { uri, size, modified: lastModified, name: canAdd({ name, size: 1 }) || !extension ? name : `${name}${extension}` };
    if (canAdd(file)) all.set(uri, file);
    else left += 1;
  }
  return { files: [...all.values()], left };
}

export interface NewFolder {
  name: string;
  linked: boolean;
  account: TypedAccount;
}

/** What is wrong with the form so far, by its field, and whether it can be saved. */
export function checkNewFolder({ name, linked, account }: NewFolder, files: number): { name?: string; account?: string; ready: boolean } {
  const nameProblem = ownFolderProblem(name) ?? undefined;
  const checked = linked && account.account.trim() ? checkTyped(account) : null;
  return {
    name: nameProblem,
    account: checked && !checked.ok ? checked.message : undefined,
    ready: name.trim() !== "" && !nameProblem && files > 0 && (!linked || checked?.ok === true),
  };
}

export interface OwnFilesPc {
  act: (action: PhoneAction) => Promise<ActionDone>;
  sendPart: (query: string, bytes: Uint8Array<ArrayBuffer>) => Promise<OwnFileAnswer | null>;
  /** Reads part of a file. Throws `FileProblem` when Android won't give it. */
  read: (file: PickedFile, from: number, to: number) => Promise<Uint8Array<ArrayBuffer>>;
  newId: () => string;
  stop: AbortSignal;
  wait: (ms: number) => Promise<void>;
  onProgress: (progress: AddProgress) => void;
}

/** Copies the files into a folder that is on the PC. A connection that goes is waited for. */
export function sendFiles(pc: OwnFilesPc, folder: string, files: readonly PickedFile[]): Promise<AddResult> {
  let waited = 0;
  return addFiles(
    {
      partBytes: PHONE_PART_BYTES,
      send: async (file, query, from, to) => pc.sendPart(query, await pc.read(file, from, to)),
      drop: (transfer) => void pc.act({ action: "own.drop", ...transfer }).catch(() => undefined),
      stopped: () => pc.stop.aborted,
      again: async (missed) => {
        if (missed === 1) waited = 0;
        const ms = Math.min(LONGEST_WAIT_MS, 1000 * 2 ** (missed - 1));
        await pc.wait(ms);
        waited += ms;
        return waited < GIVE_UP_MS;
      },
      newId: pc.newId,
    },
    folder,
    files,
    pc.onProgress,
  );
}

/** How Save went: `folder` is set once there is one to open, `field` says where the reason belongs. */
export type Saved = { folder: string; text: string; danger: boolean } | { folder: null; error: string | null; field?: "account" };

export async function saveNewFolder(pc: OwnFilesPc, { name, linked, account }: NewFolder, files: readonly PickedFile[]): Promise<Saved> {
  let folder: string;
  try {
    folder = (await pc.act({ action: "own.create", folder: name.trim(), ...(linked ? { linked: account } : {}) })).folder ?? name.trim();
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    // It says why with 409. 400 is a PC that doesn't know the action.
    if (error.status === 400) return { folder: null, error: TOO_OLD };
    return { folder: null, error: error.message, ...(error.field === "account" ? { field: "account" } : {}) };
  }
  const result = await sendFiles(pc, folder, files);
  if (result.added > 0) return { folder, ...told(folder, result) };
  const gone = await pc.act({ action: "own.discard", account: folder }).then(
    () => true,
    () => false,
  );
  const why = result.stopped ? null : (result.error ?? "None of the files could be added, so the folder wasn't made.");
  return { folder: null, error: gone ? why : `${why ? `${why} ` : ""}The empty folder ${folder} is still on your PC.` };
}

export async function saveInto(pc: OwnFilesPc, folder: string, files: readonly PickedFile[]): Promise<{ text: string; danger: boolean }> {
  return told(folder, await sendFiles(pc, folder, files));
}

function told(folder: string, result: AddResult) {
  const { tone, text } = addedMessage(folder, result);
  return { text, danger: tone === "danger" };
}

/** Beside the bar while files are copied. */
export const copyingLine = ({ done, total, waiting }: AddProgress) =>
  waiting ? "Waiting for your PC. It goes on by itself." : `Copying ${formatCount(Math.min(done + 1, total))} of ${formatCount(total)}`;

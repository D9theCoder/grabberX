import { OWN_PART_BYTES } from "@grabberx/shared/lib/own-files";
import { addFiles } from "@grabberx/shared/lib/own-upload";
import type { AddProgress, AddResult, OwnFile, OwnFileAnswer } from "@grabberx/shared/lib/own-upload";

const TRIES = 3;
/** Something else has the folder for a moment, a phone's download that is being saved for one. */
const BUSY_MS = 500;

/** Copies chosen files into the account's folder, through `/api/library/files`. */
export function copyFiles(account: string, files: readonly File[], signal: AbortSignal, onProgress: (progress: AddProgress) => void): Promise<AddResult> {
  const chosen = files.map((file): OwnFile & { file: File } => ({ name: file.name, size: file.size, modified: file.lastModified, file }));
  return addFiles(
    {
      partBytes: OWN_PART_BYTES,
      send: async ({ file }, query, from, to) => {
        const response = await fetch(`/api/library/files?${query}`, { method: "POST", body: file.slice(from, to), signal }).catch(() => null);
        return response && ((await response.json()) as OwnFileAnswer);
      },
      drop: (transfer) => void fetch(`/api/library/files?${new URLSearchParams(transfer)}`, { method: "DELETE" }).catch(() => undefined),
      stopped: () => signal.aborted,
      again: async (missed) => {
        await new Promise((resolve) => setTimeout(resolve, BUSY_MS));
        return missed < TRIES;
      },
      newId: () => [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
    },
    account,
    chosen,
    onProgress,
  );
}

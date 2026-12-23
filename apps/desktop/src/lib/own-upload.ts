import { formatCount } from "@grabberx/shared/lib/format";
import { OWN_PART_BYTES, ownFileName } from "@/lib/own-files";

export interface AddProgress {
  done: number;
  total: number;
  /** Of all files together, 0 to 1. */
  fraction: number;
}

export interface AddResult {
  added: number;
  /** The very same file was there already. */
  had: number;
  failed: number;
  stopped: boolean;
  /** Why the first of them failed, in words for the user. */
  error?: string;
}

/** The library shows it. An empty file is what is left of a copy that failed. */
export const canAdd = (file: Pick<File, "name" | "size">): boolean => file.size > 0 && ownFileName(file.name) !== null;

const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const count = (files: number) => `${formatCount(files)} ${files === 1 ? "file" : "files"}`;

type Answer = { ok: true; done: false; have: number } | { ok: true; done: true; added: boolean } | { ok: false; error: string };

/** The folder or the drive refuses, so the files after this one would be refused too. */
class Refused extends Error {}

const TRIES = 3;

async function send(account: string, file: File, signal: AbortSignal, onSent: (bytes: number) => void): Promise<boolean> {
  const upload = newId();
  const where = new URLSearchParams({ account, upload });
  let have = 0;
  try {
    for (let missed = 0; ; ) {
      const query = new URLSearchParams({ account, upload, name: file.name, size: String(file.size), modified: String(Math.max(0, Math.round(file.lastModified))), offset: String(have) });
      const response = await fetch(`/api/library/files?${query}`, { method: "POST", body: file.slice(have, have + OWN_PART_BYTES), signal }).catch((error: unknown) => {
        // The answer got lost, or the file can't be read any more. The next try tells which.
        if (signal.aborted || (missed += 1) >= TRIES) throw error;
        return null;
      });
      if (!response) continue;
      const answer = (await response.json()) as Answer;
      if (!answer.ok) {
        if ([404, 409, 507].includes(response.status)) throw new Refused(answer.error);
        throw new Error(answer.error);
      }
      if (answer.done) return answer.added;
      if (answer.have <= have && (missed += 1) >= TRIES) throw new Error("The file couldn't be saved. Try again.");
      have = answer.have;
      onSent(have);
    }
  } catch (error) {
    if (!(error instanceof Refused)) void fetch(`/api/library/files?${where}`, { method: "DELETE" }).catch(() => undefined);
    throw error;
  }
}

/** Copies the files into the account's folder, one after another. The originals stay where they are. */
export async function addFiles(account: string, files: readonly File[], signal: AbortSignal, onProgress: (progress: AddProgress) => void): Promise<AddResult> {
  const result: AddResult = { added: 0, had: 0, failed: 0, stopped: false };
  const bytes = files.reduce((sum, file) => sum + file.size, 0) || 1;
  let before = 0;
  for (const [index, file] of files.entries()) {
    const report = (sent: number) => onProgress({ done: index, total: files.length, fraction: Math.min(1, (before + sent) / bytes) });
    report(0);
    try {
      if (await send(account, file, signal, report)) result.added += 1;
      else result.had += 1;
    } catch (error) {
      if (signal.aborted) return { ...result, stopped: true };
      if (error instanceof Refused) return { ...result, failed: result.failed + files.length - index, error: error.message };
      result.failed += 1;
      result.error ??= `${file.name} couldn't be added.`;
    }
    before += file.size;
  }
  onProgress({ done: files.length, total: files.length, fraction: 1 });
  return result;
}

export function addedMessage(folder: string, { added, had, failed, stopped, error }: AddResult): { tone: "info" | "danger"; text: string } {
  const parts = [added > 0 || (had === 0 && failed === 0) ? `Added ${count(added)} to ${folder}.` : null];
  if (had > 0) parts.push(`${count(had)} ${had === 1 ? "was" : "were"} there already.`);
  if (failed > 0) parts.push(`${count(failed)} couldn't be added.`, error ?? null);
  if (stopped) parts.push("The rest wasn't added.");
  return { tone: failed > 0 ? "danger" : "info", text: parts.filter(Boolean).join(" ") };
}

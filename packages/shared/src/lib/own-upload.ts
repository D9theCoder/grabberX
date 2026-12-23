import { formatCount } from "./format";
import { ownFileName } from "./own-files";

/** Sending the user's own files to the PC, from its window and from a phone (ADR-45). How a part travels is the app's. */

export interface AddProgress {
  done: number;
  total: number;
  /** Of all files together, 0 to 1. */
  fraction: number;
  /** The PC doesn't answer, and what is left goes on when it does. */
  waiting?: boolean;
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

export interface OwnFile {
  name: string;
  size: number;
  /** When it was last changed, Unix time in milliseconds. */
  modified: number;
}

/** What the PC says to one part. `busy`: something else has the folder for a moment, so the part is sent again. */
export type OwnFileAnswer = { ok: true; done: false; have: number } | { ok: true; done: true; added: boolean } | { ok: false; status: number; error: string; busy?: boolean };

/** The file itself is why it can't be sent, so sending it again is no use. The message is for the user. */
export class FileProblem extends Error {}

export interface Sender<File extends OwnFile> {
  partBytes: number;
  /** Sends the file's bytes from `from` to `to`. Null when no answer came. */
  send: (file: File, query: string, from: number, to: number) => Promise<OwnFileAnswer | null>;
  /** The half file on the PC can go. */
  drop: (transfer: { account: string; upload: string }) => void;
  stopped: () => boolean;
  /** Waits before a part is sent again, `missed` tries after the last that got anywhere. False: no more tries. */
  again: (missed: number) => Promise<boolean>;
  /** Names one transfer: 32 hex digits. */
  newId: () => string;
}

/** The library shows it. An empty file is what is left of a copy that failed. */
export const canAdd = (file: Pick<OwnFile, "name" | "size">): boolean => file.size > 0 && ownFileName(file.name) !== null;

const count = (files: number) => `${formatCount(files)} ${files === 1 ? "file" : "files"}`;

/** The folder, the drive or the PC refuses, so the files after this one would be refused too. */
class Refused extends Error {}
class Stopped extends Error {}

const REFUSES_ALL = [401, 403, 404, 409, 507];
/** The PC lost what it had of a file this often: something there takes it away. */
const RESTARTS = 3;

async function sendFile<File extends OwnFile>(sender: Sender<File>, account: string, file: File, onSent: (bytes: number, waiting: boolean) => void): Promise<boolean> {
  const upload = sender.newId();
  let have = 0;
  let missed = 0;
  let restarts = 0;
  try {
    for (;;) {
      if (sender.stopped()) throw new Stopped();
      const query = new URLSearchParams({ account, upload, name: file.name, size: String(file.size), modified: String(Math.max(0, Math.round(file.modified))), offset: String(have) });
      const answer = await sender.send(file, query.toString(), have, Math.min(file.size, have + sender.partBytes));
      if (sender.stopped() && !(answer?.ok && answer.done)) throw new Stopped();
      if (answer === null || (!answer.ok && answer.busy)) {
        missed += 1;
        onSent(have, true);
        if (!(await sender.again(missed)) && !sender.stopped()) throw new Refused(answer?.error ?? "Your PC stopped answering.");
        continue;
      }
      if (!answer.ok) throw REFUSES_ALL.includes(answer.status) ? new Refused(answer.error) : new Error(answer.error);
      if (answer.done) return answer.added;
      if (answer.have > have) missed = 0;
      else if ((restarts += 1) >= RESTARTS) throw new Error("The file couldn't be saved. Try again.");
      have = answer.have;
      onSent(have, false);
    }
  } catch (error) {
    sender.drop({ account, upload });
    throw error;
  }
}

/** Copies the files into the account's folder, one after another. The originals stay where they are. */
export async function addFiles<File extends OwnFile>(sender: Sender<File>, account: string, files: readonly File[], onProgress: (progress: AddProgress) => void): Promise<AddResult> {
  const result: AddResult = { added: 0, had: 0, failed: 0, stopped: false };
  const bytes = files.reduce((sum, file) => sum + file.size, 0) || 1;
  let before = 0;
  for (const [index, file] of files.entries()) {
    const report = (sent: number, waiting: boolean) => onProgress({ done: index, total: files.length, fraction: Math.min(1, (before + sent) / bytes), ...(waiting ? { waiting } : {}) });
    report(0, false);
    try {
      if (await sendFile(sender, account, file, report)) result.added += 1;
      else result.had += 1;
    } catch (error) {
      if (error instanceof Stopped) return { ...result, stopped: true };
      if (error instanceof Refused) return { ...result, failed: result.failed + files.length - index, error: error.message };
      result.failed += 1;
      result.error ??= error instanceof FileProblem ? error.message : `${file.name} couldn't be added.`;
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

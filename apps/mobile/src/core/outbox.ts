/**
 * Photos and videos added while the PC is away (ADR-61). They are copied into the app, so that they are still there after a
 * restart, and go to the PC once it is back. Pure.
 */
import { ownFileName } from "@grabberx/shared/lib/own-files";
import type { TypedAccount } from "@grabberx/shared/lib/own-files";
import type { OwnFileAnswer } from "@grabberx/shared/lib/own-upload";
import { SITE_IDS } from "@grabberx/shared/lib/spec";
import type { PhoneFile } from "../../modules/phone-downloads";

export interface OutboxFile {
  /** 32 hex digits. The PC goes by it on with a file that was cut off, and takes no file twice. */
  upload: string;
  name: string;
  size: number;
  modified: number;
}

export interface OutboxJob {
  id: string;
  at: number;
  folder: string;
  /** The folder is to be made first. `linked`: the account it gets. */
  make?: { linked?: TypedAccount };
  files: readonly OutboxFile[];
  /** `ask`: a folder by this name came to the PC meanwhile. `no`: the PC won't have them, and `why` says so. */
  state: "waiting" | "ask" | "no";
  why?: string;
}
export type Outbox = readonly OutboxJob[];

export const bytesOf = (files: readonly { size: number }[]) => files.reduce((sum, file) => sum + file.size, 0);

/** More files for a folder that waits already go with it. */
export function withJob(outbox: Outbox, job: OutboxJob): Outbox {
  const same = outbox.find((other) => other.folder.toLowerCase() === job.folder.toLowerCase());
  return same && !job.make ? outbox.map((other) => (other === same ? { ...same, files: [...same.files, ...job.files] } : other)) : [...outbox, job];
}

export const changedJob = (outbox: Outbox, id: string, change: Partial<OutboxJob>): Outbox => outbox.map((job) => (job.id === id ? { ...job, ...change } : job));

/** Without files that arrived or were taken back, and without a job that has none left. */
export const withoutUploads = (outbox: Outbox, gone: ReadonlySet<string>): Outbox =>
  outbox.flatMap((job) => {
    const files = job.files.filter((file) => !gone.has(file.upload));
    return files.length === job.files.length ? [job] : files.length > 0 ? [{ ...job, files }] : [];
  });

export const outboxRenamed = (outbox: Outbox, from: string, to: string): Outbox => outbox.map((job) => (job.folder.toLowerCase() === from.toLowerCase() && !job.make ? { ...job, folder: to } : job));

/** Where they stand in the library until the PC has them. No download uses the name, and two files of one name stay two. */
const PLACE = "On its way";
export const outboxPath = (file: OutboxFile) => `${PLACE}/${file.upload.slice(0, 8)}/${ownFileName(file.name) ?? file.name}`;

export const outboxAsPhoneFiles = (outbox: Outbox, uriOf: (file: OutboxFile) => string): PhoneFile[] =>
  outbox.flatMap((job) =>
    job.files.map((file) => ({ folder: job.folder, path: outboxPath(file), site: job.make?.linked?.site ?? "url", size: file.size, mtime: file.modified, uri: uriOf(file), sent: 0 as const })),
  );

export type Sent =
  | { state: "done"; added: boolean }
  /** No answer: everything waits. */
  | { state: "away" }
  /** Something is in the way that goes by itself or can be put right on the PC. The next time may do. */
  | { state: "later"; why: string }
  | { state: "no"; why: string };

/** The PC lost what it had of a file this often: something there takes it away. */
const RESTARTS = 3;

/** Sends one file from where the PC says it is. */
export async function sendOutboxFile(
  account: string,
  file: OutboxFile,
  partBytes: number,
  send: (query: string, from: number, to: number) => Promise<OwnFileAnswer | null>,
): Promise<Sent> {
  let have = 0;
  let restarts = 0;
  for (;;) {
    const query = new URLSearchParams({ account, upload: file.upload, name: file.name, size: String(file.size), modified: String(Math.max(0, Math.round(file.modified))), offset: String(have) });
    const answer = await send(query.toString(), have, Math.min(file.size, have + partBytes));
    if (answer === null) return { state: "away" };
    if (!answer.ok) {
      if (answer.status === 401) return { state: "away" };
      // A download in the folder, a full drive, or a fault of the moment.
      if (answer.busy || answer.status === 409 || answer.status >= 500) return { state: "later", why: answer.error };
      return { state: "no", why: answer.error };
    }
    if (answer.done) return { state: "done", added: answer.added };
    if (answer.have <= have && (restarts += 1) >= RESTARTS) return { state: "later", why: `${file.name} couldn't be saved on the PC.` };
    have = answer.have;
  }
}

const isFile = (value: Partial<OutboxFile> | null): value is OutboxFile =>
  /^[0-9a-f]{32}$/.test(value?.upload ?? "") && typeof value?.name === "string" && typeof value.size === "number" && typeof value.modified === "number";

export function parseOutbox(text: string | null): Outbox {
  const value: unknown = JSON.parse(text ?? "[]");
  if (!Array.isArray(value)) return [];
  return value.flatMap((job: Partial<OutboxJob> | null): OutboxJob[] => {
    const files = Array.isArray(job?.files) ? job.files.filter(isFile) : [];
    if (typeof job?.id !== "string" || typeof job.folder !== "string" || files.length === 0) return [];
    const linked = job.make?.linked;
    const known = linked && SITE_IDS.includes(linked.site) && typeof linked.account === "string";
    return [
      {
        id: job.id,
        at: typeof job.at === "number" ? job.at : 0,
        folder: job.folder,
        ...(job.make ? { make: known ? { linked } : {} } : {}),
        files,
        state: job.state === "ask" || job.state === "no" ? job.state : "waiting",
        ...(typeof job.why === "string" ? { why: job.why } : {}),
      },
    ];
  });
}

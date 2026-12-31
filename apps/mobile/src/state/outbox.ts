/** Photos and videos that wait for the PC, copied into the app, and sending them once it is back (ADR-61). */
import { useSyncExternalStore } from "react";
import { File, FileMode, Paths } from "expo-file-system";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import { act, ApiError, sendOwnPart } from "../core/api";
import type { Fetch, Session } from "../core/api";
import { PHONE_PART_BYTES } from "../core/own-files";
import type { NewFolder, PickedFile } from "../core/own-files";
import { bytesOf, changedJob, outboxAsPhoneFiles, outboxPath, outboxRenamed as renamedIn, parseOutbox, sendOutboxFile, withJob, withoutUploads } from "../core/outbox";
import type { Outbox, OutboxFile } from "../core/outbox";
import { deletePhoneFiles } from "../../modules/phone-downloads";
import type { PhoneFile } from "../../modules/phone-downloads";
import { newId, reader, sendBytes } from "./own-files";
import { outboxDir, readDocNow, writeDocNow } from "./storage";
import { asWork } from "./work";

const OUTBOX = "outbox.json";
/** What stays free on the phone. */
const SPARE_BYTES = 500 * 1024 * 1024;

let outbox: Outbox | null = null;
let shown: { of: Outbox; files: PhoneFile[] } = { of: [], files: [] };
const listeners = new Set<() => void>();

const outboxNow = (): Outbox => (outbox ??= readDocNow(OUTBOX, parseOutbox));
function setOutbox(next: Outbox): void {
  outbox = next;
  writeDocNow(OUTBOX, JSON.stringify(next));
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useOutbox = (): Outbox => useSyncExternalStore(subscribe, outboxNow);

/** The ending says what kind of file it is. */
const fileOf = ({ upload, name }: OutboxFile) => new File(outboxDir(), `${upload}${/\.[a-z0-9]+$/i.exec(name)?.[0].toLowerCase() ?? ""}`);

/** They stand in the library among this phone's own until the PC has them. */
function asPhoneFiles(): PhoneFile[] {
  const now = outboxNow();
  if (shown.of !== now) shown = { of: now, files: outboxAsPhoneFiles(now, (file) => fileOf(file).uri) };
  return shown.files;
}
export const useOutboxFiles = (): readonly PhoneFile[] => useSyncExternalStore(subscribe, asPhoneFiles);

function forget(files: readonly OutboxFile[]): void {
  // First out of the list: a file without its entry is only room, and one the other way round could not be sent.
  setOutbox(withoutUploads(outboxNow(), new Set(files.map(({ upload }) => upload))));
  for (const file of files) {
    try {
      if (fileOf(file).exists) fileOf(file).delete();
    } catch (error) {
      console.warn("Couldn't delete the copy of a file the PC has.", error);
    }
  }
}

/** Copies what was picked into the app and has it wait. `onCopied` says how many are. Rejects with the reason, and then nothing waits. */
export async function addLater(folder: string, make: Pick<NewFolder, "linked" | "account"> | null, picked: readonly PickedFile[], stop: AbortSignal, onCopied: (files: number) => void): Promise<void> {
  if (Paths.availableDiskSpace - bytesOf(picked) < SPARE_BYTES) throw new Error(`This phone has no room for a copy of these files (${formatBytes(bytesOf(picked))}). Add them while your PC can be reached.`);
  const dir = outboxDir();
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  const files: OutboxFile[] = [];
  const { read, close } = reader();
  try {
    for (const from of picked) {
      const file = { upload: newId(), name: from.name, size: from.size, modified: from.modified };
      files.push(file);
      const to = fileOf(file);
      to.create();
      const handle = to.open(FileMode.WriteOnly);
      try {
        for (let at = 0; at < from.size; at += PHONE_PART_BYTES) {
          if (stop.aborted) throw new Error("Nothing was added.");
          await handle.writeBytes(await read(from, at, Math.min(from.size, at + PHONE_PART_BYTES)));
        }
      } finally {
        handle.close();
      }
      onCopied(files.length);
    }
  } catch (error) {
    for (const file of files) if (fileOf(file).exists) fileOf(file).delete();
    throw error;
  } finally {
    close();
  }
  setOutbox(withJob(outboxNow(), { id: newId(), at: Date.now(), folder, ...(make ? { make: make.linked ? { linked: make.account } : {} } : {}), files, state: "waiting" }));
}

export function dropJob(id: string): void {
  const job = outboxNow().find((other) => other.id === id);
  if (job) forget(job.files);
}
/** Into the folder that is there, or another try. */
export const allowJob = (id: string): void => {
  const job = outboxNow().find((other) => other.id === id);
  if (job) setOutbox(changedJob(outboxNow(), id, { state: "waiting", why: undefined, ...(job.state === "ask" ? { make: undefined } : {}) }));
};
export const outboxRenamed = (from: string, to: string): void => setOutbox(renamedIn(outboxNow(), from, to));

/** Deletes this phone's own files, whether it downloaded them or they wait here for the PC. */
export async function deleteOwnFiles(files: [folder: string, path: string][]): Promise<number> {
  const wanted = new Set(files.map(([folder, path]) => `${folder}/${path}`));
  const here = outboxNow().flatMap((job) => job.files.filter((file) => wanted.has(`${job.folder}/${outboxPath(file)}`)));
  if (here.length > 0) forget(here);
  const taken = new Set(outboxAsPhoneFiles(outboxNow(), () => "").map((file) => `${file.folder}/${file.path}`));
  const rest = files.filter(([folder, path]) => !taken.has(`${folder}/${path}`) && !path.startsWith("On its way/"));
  return here.length + (rest.length > 0 ? await deletePhoneFiles(rest) : 0);
}

let sending: Promise<boolean> | null = null;

/** Sends what waits to the PC, which just answered. True when it took any. A file cut off goes on where it was the next time. */
export function sendOutbox(session: Session, isCurrent: () => boolean): Promise<boolean> {
  if (outboxNow().every((job) => job.state !== "waiting")) return Promise.resolve(false);
  sending ??= (async () => {
    let any = false;
    let left = outboxNow().reduce((sum, job) => sum + job.files.length, 0);
    const { read, close } = reader();
    const never = new AbortController().signal;
    try {
      await asWork(
        () => `${formatCount(left)} ${left === 1 ? "file" : "files"} to your PC`,
        async () => {
          for (const { id } of outboxNow().filter((job) => job.state === "waiting")) {
            const job = () => outboxNow().find((other) => other.id === id);
            const made = job();
            if (made?.make) {
              try {
                const { folder } = await act(session, { action: "own.create", folder: made.folder, ...(made.make.linked ? { linked: made.make.linked } : {}) });
                if (!isCurrent()) return;
                setOutbox(changedJob(outboxNow(), id, { make: undefined, folder: folder ?? made.folder }));
              } catch (error) {
                if (!(error instanceof ApiError) || error.kind !== "refused") return;
                // A folder by that name is there: made by an answer that got lost, or by someone else.
                const isThere = error.status === 409 && /already exists/.test(error.message);
                const isBusy = error.status === 409 && /busy/.test(error.message);
                if (!isBusy) setOutbox(changedJob(outboxNow(), id, isThere ? { state: "ask", why: `There is a folder called ${made.folder} on your PC already.` } : { state: "no", why: error.message }));
                continue;
              }
              any = true;
            }
            for (let file = job()?.files[0]; file; file = job()?.files[0]) {
              const now = file;
              const { folder } = job()!;
              const sent = await sendOutboxFile(folder, now, PHONE_PART_BYTES, async (query, from, to) => {
                const copy = fileOf(now);
                const bytes = await read({ uri: copy.uri, name: now.name, size: now.size, modified: now.modified }, from, to);
                return sendOwnPart(session, query, bytes, never, sendBytes as Fetch);
              }).catch((error: unknown) => ({ state: "no" as const, why: error instanceof Error ? error.message : "A file couldn't be read." }));
              if (!isCurrent()) return;
              if (sent.state === "away") return;
              if (sent.state !== "done") {
                setOutbox(changedJob(outboxNow(), id, { ...(sent.state === "no" ? { state: "no" as const } : {}), why: sent.why }));
                break;
              }
              any = true;
              left -= 1;
              forget([now]);
            }
          }
        },
      );
    } finally {
      close();
    }
    return any;
  })().finally(() => {
    sending = null;
  });
  return sending;
}

/** For unpairing; the copies go with the rest of the pairing's. */
export function forgetOutbox(): void {
  outbox = [];
  for (const listener of listeners) listener();
}

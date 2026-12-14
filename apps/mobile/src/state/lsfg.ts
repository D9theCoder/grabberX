/**
 * The LSFG shaders of the user's own Lossless Scaling, as their PC translated them for this phone: fetched once for each
 * version of it, kept in the app's own folder, and deleted on unpair.
 */
import { Directory, File, Paths } from "expo-file-system";
import { useSyncExternalStore } from "react";
import { fetchLsfgShaders, lsfgShadersSource } from "../core/api";
import type { Session } from "../core/api";

export interface LsfgState {
  /** The file of shaders as the native side reads it, or null while there is none. */
  path: string | null;
  fetching: boolean;
  /** Why they couldn't be fetched the last time. */
  error: string | null;
}

const folder = () => new Directory(Paths.document, "lsfg");
const nativePath = (file: File) => decodeURIComponent(file.uri.replace(/^file:\/\//, ""));

function held(): string | null {
  try {
    const found = folder().exists ? folder().list().find((entry): entry is File => entry instanceof File && entry.name.endsWith(".bin")) : undefined;
    return found ? nativePath(found) : null;
  } catch {
    return null;
  }
}

let current: LsfgState | null = null;
let running: Promise<void> | null = null;
/** Raised by unpairing, so a fetch still out keeps nothing. */
let generation = 0;
const listeners = new Set<() => void>();

const read = () => (current ??= { path: held(), fetching: false, error: null });

function change(next: Partial<LsfgState>) {
  current = { ...read(), ...next };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useLsfg = () => useSyncExternalStore(subscribe, read);

export const lsfgShaders = () => read().path;

async function fetchShaders(session: Session, mine: number): Promise<void> {
  const answer = await fetchLsfgShaders(session);
  if (mine !== generation) return;
  if (answer === null) throw new Error("Update grabberX on your PC to use LSFG.");
  if ("error" in answer) throw new Error(answer.error);
  const directory = folder();
  directory.create({ intermediates: true, idempotent: true });
  const file = new File(directory, `${answer.id}.bin`);
  if (!file.exists) {
    const { uri, headers } = lsfgShadersSource(session);
    // Named as whole only once it is, so half a download is never read.
    const part = new File(directory, `${answer.id}.part`);
    await File.downloadFileAsync(uri, part, { headers, idempotent: true });
    if (mine !== generation) {
      if (part.exists) part.delete();
      return;
    }
    await part.move(file);
  }
  for (const entry of directory.list()) {
    if (entry instanceof File && entry.name !== `${answer.id}.bin`) entry.delete();
  }
  change({ path: held(), error: null });
}

/** Brings the phone's shaders up to the PC's. Never rejects: what went wrong is in the state. */
export function syncLsfg(session: Session): Promise<void> {
  if (running) return running;
  const mine = generation;
  change({ fetching: true });
  running = fetchShaders(session, mine)
    .catch((error: unknown) => {
      // The ones already held still work without the PC.
      if (mine === generation && !read().path) change({ error: error instanceof Error ? error.message : "The shaders couldn't be fetched." });
    })
    .finally(() => {
      if (mine === generation) {
        running = null;
        change({ fetching: false });
      }
    });
  return running;
}

export function forgetLsfg(): void {
  generation += 1;
  running = null;
  try {
    if (folder().exists) folder().delete();
  } catch (error) {
    console.warn("Couldn't delete the LSFG shaders.", error);
  }
  change({ path: null, fetching: false, error: null });
}

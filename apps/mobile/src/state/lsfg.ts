/**
 * The LSFG shaders of the user's own Lossless Scaling. Their PC translates them for this phone: fetched once for each
 * version of LSFG and of Lossless Scaling, kept side by side in the app's own folder, and deleted on unpair. Or the phone
 * makes them itself from a Lossless.dll the user chose; those come first, and stay until the user removes them.
 */
import { Directory, File, Paths } from "expo-file-system";
import { useEffect, useState, useSyncExternalStore } from "react";
import { bundleName, bundleVersion, LSFG_VERSIONS, replacedBundles } from "@grabberx/shared/lib/lsfg";
import type { LsfgVersion } from "@grabberx/shared/lib/lsfg";
import { importedLsfg, importLsfg, importsLsfg, removeImportedLsfg } from "../../modules/smooth-motion";
import { fetchLsfgShaders, lsfgShadersSource } from "../core/api";
import type { Session } from "../core/api";

export interface LsfgState {
  /** The file of shaders as the native side reads it, or null while there is none. */
  path: string | null;
  /** Made on this phone, and not by the PC. */
  imported: boolean;
  fetching: boolean;
  /** Why they couldn't be fetched the last time. */
  error: string | null;
}

/** Said while a version is chosen that this phone hasn't been given yet. */
export const LSFG_WAITS = importsLsfg
  ? "Connect to your PC once, or choose Lossless.dll in Settings → Motion. Until then open-svpflow smooths videos."
  : "Your PC has to be reachable once. Until then open-svpflow smooths videos.";

const folder = () => new Directory(Paths.document, "lsfg");
const nativePath = (file: File) => decodeURIComponent(file.uri.replace(/^file:\/\//, ""));

function made(version: LsfgVersion): string | null {
  try {
    return importedLsfg().find((path) => bundleVersion(path.slice(path.lastIndexOf("/") + 1)) === version) ?? null;
  } catch (error) {
    console.warn("Couldn't look for the LSFG shaders made on this phone.", error);
    return null;
  }
}

function held(version: LsfgVersion): Pick<LsfgState, "path" | "imported"> {
  const own = made(version);
  return own ? { path: own, imported: true } : { path: fetched(version), imported: false };
}

function fetched(version: LsfgVersion): string | null {
  try {
    const files = folder().exists ? folder().list() : [];
    const found = files.find((entry): entry is File => entry instanceof File && entry.name.endsWith(".bin") && bundleVersion(entry.name) === version);
    return found ? nativePath(found) : null;
  } catch {
    return null;
  }
}

const current = new Map<LsfgVersion, LsfgState>();
const running = new Map<LsfgVersion, Promise<void>>();
/** Raised by unpairing, so a fetch still out keeps nothing. */
let generation = 0;
const listeners = new Set<() => void>();

function read(version: LsfgVersion): LsfgState {
  const known = current.get(version);
  if (known) return known;
  const first: LsfgState = { ...held(version), fetching: false, error: null };
  current.set(version, first);
  return first;
}

function change(version: LsfgVersion, next: Partial<LsfgState>) {
  current.set(version, { ...read(version), ...next });
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useLsfg = (version: LsfgVersion) => useSyncExternalStore(subscribe, () => read(version));

export const lsfgShaders = (version: LsfgVersion) => read(version).path;

async function fetchShaders(session: Session, version: LsfgVersion, mine: number): Promise<void> {
  const answer = await fetchLsfgShaders(session, version);
  if (mine !== generation) return;
  if ("error" in answer) throw new Error(answer.error);
  const directory = folder();
  directory.create({ intermediates: true, idempotent: true });
  const name = bundleName(version, answer.id);
  const file = new File(directory, name);
  if (!file.exists) {
    const { uri, headers } = lsfgShadersSource(session, version);
    // Named as whole only once it is, so half a download is never read.
    const part = new File(directory, name.replace(/\.bin$/, ".part"));
    await File.downloadFileAsync(uri, part, { headers, idempotent: true });
    if (mine !== generation) {
      if (part.exists) part.delete();
      return;
    }
    await part.move(file);
  }
  const files = directory.list().filter((entry): entry is File => entry instanceof File);
  const old = new Set(replacedBundles(files.map((entry) => entry.name), version, answer.id));
  for (const entry of files) if (old.has(entry.name)) entry.delete();
  change(version, { ...held(version), error: null });
}

/**
 * Makes the shaders from the Lossless.dll at `uri`. Answers why it couldn't, in words for the user, or null once they are
 * here; the ones made before stay when it couldn't.
 */
export async function importLibrary(uri: string): Promise<string | null> {
  const answer = await importLsfg(uri);
  for (const version of LSFG_VERSIONS) change(version, "error" in answer ? {} : { ...held(version), error: null });
  return "error" in answer ? answer.error : null;
}

/** Back to the ones from the PC, if it sent any. */
export async function removeImported(): Promise<void> {
  await removeImportedLsfg();
  for (const version of LSFG_VERSIONS) change(version, held(version));
}

/**
 * Brings the phone's shaders of `version` up to the PC's, unless it has some of its own making. Never rejects: what went
 * wrong is in the state.
 */
export function syncLsfg(session: Session, version: LsfgVersion): Promise<void> {
  if (read(version).imported) return Promise.resolve();
  const already = running.get(version);
  if (already) return already;
  const mine = generation;
  change(version, { fetching: true });
  const sync = fetchShaders(session, version, mine)
    .catch((error: unknown) => {
      // The ones already held still work without the PC.
      if (mine === generation && !read(version).path) change(version, { error: error instanceof Error ? error.message : "The shaders couldn't be fetched." });
    })
    .finally(() => {
      if (mine === generation) {
        running.delete(version);
        change(version, { fetching: false });
      }
    });
  running.set(version, sync);
  return sync;
}

/** Why the PC can't run `version` itself, for beside the choice; null while it can, or nothing is known. */
export function usePcLsfg(session: Session | null, version: LsfgVersion | null): string | null {
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    setProblem(null);
    if (!session || version === null) return;
    let gone = false;
    fetchLsfgShaders(session, version).then(
      (answer) => {
        if (!gone && "error" in answer) setProblem(answer.error);
      },
      // Out of reach, which the app says elsewhere.
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [session, version]);
  return problem;
}

/** For unpairing. What the user gave this phone themselves isn't the PC's, and stays. */
export function forgetLsfg(): void {
  generation += 1;
  running.clear();
  try {
    if (folder().exists) folder().delete();
  } catch (error) {
    console.warn("Couldn't delete the LSFG shaders.", error);
  }
  for (const version of LSFG_VERSIONS) change(version, { ...held(version), fetching: false, error: null });
}

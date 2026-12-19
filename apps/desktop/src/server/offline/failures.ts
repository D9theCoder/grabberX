import "server-only";
import { join } from "node:path";
import { serial } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, readJson, writeJson } from "@/server/store";

/** A failure can have a passing cause (a full disk, a driver update), so even a settled one is not kept for good. */
const OFFLINE_FAILURE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Tries before a file is given up on. Each wait is longer than the one before. */
const OFFLINE_MAX_ATTEMPTS = 3;
const RETRY_STEP_MS = 10 * 60 * 1000;

interface Failure {
  at: number;
  attempts: number;
}

const failureState = () =>
  globalSingleton("offline.failures", () => ({
    file: null as string | null,
    failures: new Map<string, Failure>(),
    loading: null as Promise<void> | null,
    writes: serial(),
  }));

const failuresFile = () => join(gatherHome(), "offline-failed.json");

async function readFailures(file: string): Promise<Map<string, Failure>> {
  const saved = (await readJson(file)) as { version?: number; items?: Record<string, Partial<Failure> | null> } | undefined;
  // Version 1 recorded timeouts of the old encoder as final answers; its keys belong to presets that no longer exist.
  if (saved?.version !== 2) return new Map();
  return new Map(
    Object.entries(saved.items ?? {}).flatMap(([key, entry]) =>
      typeof entry?.at === "number" && typeof entry.attempts === "number" ? [[key, { at: entry.at, attempts: entry.attempts }]] : [],
    ),
  );
}

export async function loadOfflineFailures(): Promise<void> {
  const state = failureState();
  const file = failuresFile();
  if (state.file !== file) {
    state.file = file;
    state.failures = new Map();
    state.loading = readFailures(file).then((items) => {
      if (state.file === file) state.failures = items;
    });
  }
  await state.loading;
}

/** True once a file has failed `OFFLINE_MAX_ATTEMPTS` times, recently enough to believe it. Keys include the file's version and the preset. */
export function hasOfflineFailure(key: string, now = Date.now()): boolean {
  const failure = failureState().failures.get(key);
  return failure !== undefined && failure.attempts >= OFFLINE_MAX_ATTEMPTS && now - failure.at < OFFLINE_FAILURE_TTL_MS;
}

/** The time before which a file that failed less than the limit must not be tried again; 0 when it may be tried now. */
export function offlineRetryAt(key: string): number {
  const failure = failureState().failures.get(key);
  if (!failure || failure.attempts >= OFFLINE_MAX_ATTEMPTS) return 0;
  return failure.at + failure.attempts * RETRY_STEP_MS;
}

function persist(): Promise<void> {
  const state = failureState();
  const file = failuresFile();
  return state
    .writes(() => writeJson(file, { version: 2, items: Object.fromEntries(state.failures) }))
    .catch((error: unknown) => console.error("grabberX: could not save the list of failed offline copies.", error));
}

/** `settled`: the cause is the file itself (a picture that cannot be decoded), so trying again would fail the same way. */
export async function recordOfflineFailure(key: string, { settled = false } = {}): Promise<void> {
  await loadOfflineFailures();
  const { failures } = failureState();
  const now = Date.now();
  failures.set(key, { at: now, attempts: settled ? OFFLINE_MAX_ATTEMPTS : (failures.get(key)?.attempts ?? 0) + 1 });
  for (const [entry, failure] of failures) {
    if (now - failure.at >= OFFLINE_FAILURE_TTL_MS) failures.delete(entry);
  }
  await persist();
}

export async function clearOfflineFailure(key: string): Promise<void> {
  await loadOfflineFailures();
  if (failureState().failures.delete(key)) await persist();
}

/** Forgets every failure, so each file is tried again: Settings' "Try failed copies again". */
export async function clearAllOfflineFailures(): Promise<void> {
  await loadOfflineFailures();
  const { failures } = failureState();
  if (failures.size === 0) return;
  failures.clear();
  await persist();
}

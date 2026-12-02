import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gatherHome, writeAtomic } from "@/server/store";

/** A failure can have a passing cause (a full disk, a driver update), so even a settled one is not kept for good. */
export const OFFLINE_FAILURE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Tries before a file is given up on. Each wait is longer than the one before. */
export const OFFLINE_MAX_ATTEMPTS = 3;
const RETRY_STEP_MS = 10 * 60 * 1000;

interface Failure {
  at: number;
  attempts: number;
}

interface FailureState {
  file: string | null;
  failures: Map<string, Failure>;
  loading: Promise<void> | null;
  writes: Promise<void>;
}

const FAILURES_STATE_KEY = Symbol.for("gather.offline.failures");

function failureState(): FailureState {
  const holder = globalThis as unknown as Record<symbol, FailureState | undefined>;
  return (holder[FAILURES_STATE_KEY] ??= {
    file: null,
    failures: new Map(),
    loading: null,
    writes: Promise.resolve(),
  });
}

function failuresFile(): string {
  return join(gatherHome(), "offline-failed.json");
}

async function readFailures(file: string): Promise<Map<string, Failure>> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as { version?: number; items?: Record<string, unknown> };
    // Version 1 recorded timeouts of the old encoder as final answers; its keys belong to presets that no longer exist.
    if (parsed.version !== 2) return new Map();
    const items = new Map<string, Failure>();
    for (const [key, value] of Object.entries(parsed.items ?? {})) {
      const entry = value as Partial<Failure> | null;
      if (entry && typeof entry.at === "number" && typeof entry.attempts === "number") {
        items.set(key, { at: entry.at, attempts: entry.attempts });
      }
    }
    return items;
  } catch {
    return new Map();
  }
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

async function persist(state: FailureState, file: string): Promise<void> {
  const data = JSON.stringify({ version: 2, items: Object.fromEntries(state.failures) });
  state.writes = state.writes
    .then(() => writeAtomic(file, data))
    .catch((error: unknown) => console.error("grabberX: could not save the list of failed offline copies.", error));
  await state.writes;
}

export interface RecordFailureOptions {
  /** The cause is the file itself (a picture that cannot be decoded), so trying again would fail the same way. */
  settled?: boolean;
}

export async function recordOfflineFailure(key: string, now = Date.now(), options: RecordFailureOptions = {}): Promise<void> {
  await loadOfflineFailures();
  const state = failureState();
  const attempts = options.settled ? OFFLINE_MAX_ATTEMPTS : (state.failures.get(key)?.attempts ?? 0) + 1;
  state.failures.set(key, { at: now, attempts });
  for (const [entry, failure] of state.failures) {
    if (now - failure.at >= OFFLINE_FAILURE_TTL_MS) state.failures.delete(entry);
  }
  await persist(state, failuresFile());
}

export async function clearOfflineFailure(key: string): Promise<void> {
  await loadOfflineFailures();
  const state = failureState();
  if (state.failures.delete(key)) await persist(state, failuresFile());
}

/** For tests. */
export function resetOfflineFailures(): void {
  const state = failureState();
  state.file = null;
  state.failures = new Map();
  state.loading = null;
}

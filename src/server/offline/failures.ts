import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gatherHome, writeAtomic } from "@/server/store";

// A failure can have a passing cause (a full disk, a broken driver), so it is not remembered for good.
export const OFFLINE_FAILURE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface FailureState {
  file: string | null;
  failedAt: Map<string, number>;
  loading: Promise<void> | null;
  writes: Promise<void>;
}

const FAILURES_STATE_KEY = Symbol.for("gather.offline.failures");

function failureState(): FailureState {
  const holder = globalThis as unknown as Record<symbol, FailureState | undefined>;
  return (holder[FAILURES_STATE_KEY] ??= {
    file: null,
    failedAt: new Map(),
    loading: null,
    writes: Promise.resolve(),
  });
}

function failuresFile(): string {
  return join(gatherHome(), "offline-failed.json");
}

async function readFailures(file: string): Promise<Map<string, number>> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as { items?: Record<string, unknown> };
    return new Map(
      Object.entries(parsed.items ?? {}).filter((entry): entry is [string, number] => typeof entry[1] === "number"),
    );
  } catch {
    return new Map();
  }
}

export async function loadOfflineFailures(): Promise<void> {
  const state = failureState();
  const file = failuresFile();
  if (state.file !== file) {
    state.file = file;
    state.failedAt = new Map();
    state.loading = readFailures(file).then((items) => {
      if (state.file === file) state.failedAt = items;
    });
  }
  await state.loading;
}

/** Keys come from `offlineDerivativeKey`, so a changed file or changed quality settings is tried again. */
export function hasOfflineFailure(key: string, now = Date.now()): boolean {
  const failedAt = failureState().failedAt.get(key);
  return failedAt !== undefined && now - failedAt < OFFLINE_FAILURE_TTL_MS;
}

export async function recordOfflineFailure(key: string, now = Date.now()): Promise<void> {
  await loadOfflineFailures();
  const state = failureState();
  const file = failuresFile();
  state.failedAt.set(key, now);
  for (const [entry, failedAt] of state.failedAt) {
    if (now - failedAt >= OFFLINE_FAILURE_TTL_MS) state.failedAt.delete(entry);
  }
  const data = JSON.stringify({ version: 1, items: Object.fromEntries(state.failedAt) });
  state.writes = state.writes
    .then(() => writeAtomic(file, data))
    .catch((error: unknown) => console.error("grabberX: could not save the list of failed offline copies.", error));
  await state.writes;
}

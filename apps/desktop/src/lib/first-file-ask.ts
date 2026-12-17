/**
 * Updates started with "Ask me after the first file". The Updates menu watches these runs and asks once the first
 * file is saved: stop there, or keep going. Kept in localStorage so the ask survives a reload of the window.
 */
const KEY = "grabberx.askAfterFirst";
/** Older asks are dropped: the run is long gone. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const FIRST_FILE_ASK_EVENT = "grabberx:first-file-ask";

export interface FirstFileAsk {
  runId: string;
  folder: string;
  at: number;
}

export function readFirstFileAsks(now = Date.now()): FirstFileAsk[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (item): item is FirstFileAsk =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as FirstFileAsk).runId === "string" &&
        typeof (item as FirstFileAsk).folder === "string" &&
        typeof (item as FirstFileAsk).at === "number" &&
        now - (item as FirstFileAsk).at < MAX_AGE_MS,
    );
  } catch {
    return [];
  }
}

function write(asks: FirstFileAsk[]) {
  try {
    if (asks.length === 0) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, JSON.stringify(asks));
  } catch {
    // Private windows can refuse storage; the ask is then only skipped.
  }
  window.dispatchEvent(new Event(FIRST_FILE_ASK_EVENT));
}

export function addFirstFileAsk(runId: string, folder: string) {
  write([...readFirstFileAsks().filter((ask) => ask.runId !== runId), { runId, folder, at: Date.now() }]);
}

export function dropFirstFileAsks(runIds: readonly string[]) {
  if (runIds.length === 0) return;
  const gone = new Set(runIds);
  write(readFirstFileAsks().filter((ask) => !gone.has(ask.runId)));
}

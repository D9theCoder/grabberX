import "server-only";
import type { CheckResult, UpdateCheckState } from "@/lib/update-check";
import { folderKey } from "@/lib/update-spec";
import { globalSingleton } from "@/server/singleton";

/** Apart from the checker so the run queue can drop a result without importing the checker, which imports the queue. */
export const checkStore = globalSingleton("update-check", () => ({
  state: { status: "idle" } as UpdateCheckState,
  /** What there is to download, by `folderKey`, whether a whole check or opening the account found it. */
  waiting: new Map<string, { newFiles: number; more: boolean }>(),
}));

export function noteResult(result: CheckResult): void {
  const key = folderKey(result.folder);
  if (result.state === "stale") checkStore.waiting.set(key, { newFiles: result.newFiles, more: result.more });
  else if (result.state === "current") checkStore.waiting.delete(key);
}

export const waitingOf = (folder: string) => checkStore.waiting.get(folderKey(folder));

/** A download for the folder makes its last answer old. */
export function dropCheckResult(folder: string): void {
  const { state } = checkStore;
  const key = folderKey(folder);
  checkStore.waiting.delete(key);
  if (state.status === "idle") return;
  checkStore.state = { ...state, results: state.results.filter((result) => folderKey(result.folder) !== key) };
}

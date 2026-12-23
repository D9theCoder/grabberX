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

/** Where `buildUpdateSpec` puts a folder's name when it says why there is no update. Any other word may equal a name. */
const NAME_IN_REASON = /(^|which site |are saved in )([\w.-]+)(?= holds single files| holds only your own files| came from\.|, so there is nothing)/;

export function renamedResults(results: readonly CheckResult[], from: string, to: string): CheckResult[] {
  const [source, target] = [folderKey(from), folderKey(to)];
  return results.flatMap((result): CheckResult[] => {
    const key = folderKey(result.folder);
    if (key !== source) return key === target ? [] : [result];
    if (result.state !== "unknown") return [{ ...result, folder: to }];
    return [{ ...result, folder: to, reason: result.reason.replace(NAME_IN_REASON, (_, before: string) => before + to) }];
  });
}

/** The files moved with the folder, so what was found for it is still true under its new name. */
export function renameCheckResult(from: string, to: string): void {
  const [source, target] = [folderKey(from), folderKey(to)];
  // What an earlier folder of the new name left behind says nothing about this one.
  if (source !== target) dropCheckResult(to);
  const waiting = checkStore.waiting.get(source);
  if (waiting) {
    checkStore.waiting.delete(source);
    checkStore.waiting.set(target, waiting);
  }
  const { state } = checkStore;
  if (state.status !== "idle") checkStore.state = { ...state, results: renamedResults(state.results, from, to) };
}

/** A download for the folder makes its last answer old. */
export function dropCheckResult(folder: string): void {
  const { state } = checkStore;
  const key = folderKey(folder);
  checkStore.waiting.delete(key);
  if (state.status === "idle") return;
  checkStore.state = { ...state, results: state.results.filter((result) => folderKey(result.folder) !== key) };
}

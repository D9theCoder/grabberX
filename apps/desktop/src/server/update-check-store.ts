import "server-only";
import type { UpdateCheckState } from "@/lib/update-check";
import { folderKey } from "@/lib/update-spec";
import { globalSingleton } from "@/server/singleton";

/** Apart from the checker so the run queue can drop a result without importing the checker, which imports the queue. */
export const checkStore = globalSingleton("update-check", () => ({ state: { status: "idle" } as UpdateCheckState }));

/** A download for the folder makes its last answer old. */
export function dropCheckResult(folder: string): void {
  const { state } = checkStore;
  if (state.status === "idle") return;
  const key = folderKey(folder);
  checkStore.state = { ...state, results: state.results.filter((result) => folderKey(result.folder) !== key) };
}

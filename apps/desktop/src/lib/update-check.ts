import { formatCount } from "@grabberx/shared/lib/format";

/** Counting stops here: past it the account is plainly stale, and each further page is another request. */
export const NEW_FILES_CAP = 100;

export type CheckOutcome =
  | { state: "stale"; newFiles: number; more: boolean }
  | { state: "current" }
  | { state: "unknown"; reason: string };

export type CheckResult = CheckOutcome & { folder: string };

export type UpdateCheckState =
  | { status: "idle" }
  | {
      status: "checking";
      total: number;
      checked: number;
      current?: string;
      /** Holding off so a site does not limit requests, until this time ("14:32" on this PC's clock). */
      waiting?: { site: string; until: string };
      results: CheckResult[];
    }
  | { status: "done"; total: number; checked: number; cancelled: boolean; results: CheckResult[] };

export function resultsOf(state: UpdateCheckState): CheckResult[] {
  return state.status === "idle" ? [] : state.results;
}

export function staleResults(state: UpdateCheckState): Extract<CheckResult, { state: "stale" }>[] {
  return resultsOf(state).filter((result) => result.state === "stale");
}

export function newFilesLabel(result: { newFiles: number; more: boolean }): string {
  return `${formatCount(result.newFiles)}${result.more ? "+" : ""} to download`;
}

export function checkSummary(state: UpdateCheckState): string {
  if (state.status === "idle") return "";
  if (state.status === "checking") {
    if (state.waiting) {
      const { site, until } = state.waiting;
      return `Checked ${state.checked} of ${state.total}. Goes on at ${until}, when ${site} takes more requests.`;
    }
    const at = Math.min(state.checked + 1, state.total);
    return state.current ? `Checking ${state.current} (${at} of ${state.total})` : "Checking…";
  }
  const stale = staleResults(state).length;
  const unknown = state.results.filter((result) => result.state === "unknown").length;
  const parts: string[] = [];
  if (state.cancelled) parts.push(`Stopped after ${state.checked} of ${state.total}.`);
  if (stale > 0) parts.push(stale === 1 ? "1 account has new files." : `${stale} accounts have new files.`);
  else if (unknown === 0 && !state.cancelled) parts.push("Everything is up to date.");
  else parts.push("No new files found.");
  if (unknown > 0) parts.push(unknown === 1 ? "1 couldn't be checked." : `${unknown} couldn't be checked.`);
  return parts.join(" ");
}

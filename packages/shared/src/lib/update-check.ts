import { z } from "zod";
import { formatCount } from "./format";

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

const resultSchema = z.discriminatedUnion("state", [
  z.object({ folder: z.string(), state: z.literal("stale"), newFiles: z.number(), more: z.boolean() }),
  z.object({ folder: z.string(), state: z.literal("current") }),
  z.object({ folder: z.string(), state: z.literal("unknown"), reason: z.string() }),
]);

/** The check as the PC sends it to a phone. A result of a kind a newer PC adds is dropped, not the whole check. */
export const updateCheckStateSchema: z.ZodType<UpdateCheckState> = z.discriminatedUnion("status", [
  z.object({ status: z.literal("idle") }),
  z.object({
    status: z.literal("checking"),
    total: z.number(),
    checked: z.number(),
    current: z.string().optional(),
    waiting: z.object({ site: z.string(), until: z.string() }).optional(),
    results: z.array(z.unknown()).transform(knownResults),
  }),
  z.object({
    status: z.literal("done"),
    total: z.number(),
    checked: z.number(),
    cancelled: z.boolean(),
    results: z.array(z.unknown()).transform(knownResults),
  }),
]);

function knownResults(results: unknown[]): CheckResult[] {
  return results.flatMap((result) => {
    const parsed = resultSchema.safeParse(result);
    return parsed.success ? [parsed.data] : [];
  });
}

/** What the Updates menu lists, from the last check and what is running now. Names compare as Windows does, ignoring case. */
export function updatesOverview(
  state: UpdateCheckState,
  busy: Iterable<string>,
  paused: Iterable<string>,
): { waiting: Extract<CheckResult, { state: "stale" }>[]; pausedWithNew: Extract<CheckResult, { state: "stale" }>[]; unknown: Extract<CheckResult, { state: "unknown" }>[] } {
  const running = new Set([...busy].map((folder) => folder.toLowerCase()));
  const held = new Set([...paused].map((folder) => folder.toLowerCase()));
  const stale = staleResults(state).filter((result) => !running.has(result.folder.toLowerCase()));
  return {
    waiting: stale.filter((result) => !held.has(result.folder.toLowerCase())),
    pausedWithNew: stale.filter((result) => held.has(result.folder.toLowerCase())),
    unknown: resultsOf(state).filter((result): result is Extract<CheckResult, { state: "unknown" }> => result.state === "unknown"),
  };
}

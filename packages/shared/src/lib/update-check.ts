import { z } from "zod";
import { formatCount, formatRelative } from "./format";

/** Counting stops here: past it the account is plainly stale, and each further page is another request. */
export const NEW_FILES_CAP = 100;

/** Why an account couldn't be checked, in the order the kinds are listed: first those the user can do something about. */
export const UNKNOWN_KINDS = ["auth", "browserCheck", "noSite", "notFound", "gone", "rateLimit", "timeout", "unsupported", "busy", "other"] as const;
export type UnknownKind = (typeof UNKNOWN_KINDS)[number];

export type CheckOutcome =
  | { state: "stale"; newFiles: number; more: boolean }
  | { state: "current" }
  /** `kind` and the account's `page` are missing from a PC, and from results saved, before grabberX kept them. */
  | { state: "unknown"; reason: string; kind?: UnknownKind; page?: string };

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
  /** `at`: when it ended, Unix time in milliseconds. */
  | { status: "done"; total: number; checked: number; cancelled: boolean; at?: number; results: CheckResult[] };

export function resultsOf(state: UpdateCheckState): CheckResult[] {
  return state.status === "idle" ? [] : state.results;
}

export function staleResults(state: UpdateCheckState): Extract<CheckResult, { state: "stale" }>[] {
  return resultsOf(state).filter((result) => result.state === "stale");
}

export function newFilesLabel(result: { newFiles: number; more: boolean }): string {
  return `${formatCount(result.newFiles)}${result.more ? "+" : ""} to download`;
}

/** With `now`, says how long ago the check ended. */
export function checkSummary(state: UpdateCheckState, now?: number): string {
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
  if (now !== undefined && state.at !== undefined) parts.push(`Checked ${formatRelative(new Date(state.at).toISOString(), new Date(now))}.`);
  return parts.join(" ");
}

type UnknownResult = Extract<CheckResult, { state: "unknown" }>;

const UNKNOWN_TITLE: Record<UnknownKind, string> = {
  auth: "Sign in again",
  browserCheck: "The site checks for a real person",
  noSite: "Website not known",
  notFound: "Account not found",
  gone: "Gone or taken down, updates paused",
  rateLimit: "The site limited requests",
  timeout: "The site didn't answer",
  unsupported: "No photos or videos found",
  busy: "Was downloading",
  other: "Couldn't be checked",
};

export interface UnknownGroup {
  kind: UnknownKind;
  title: string;
  results: UnknownResult[];
}

/** The accounts that couldn't be checked, by reason. */
export function unknownGroups(results: readonly UnknownResult[]): UnknownGroup[] {
  return UNKNOWN_KINDS.flatMap((kind) => {
    const own = results.filter((result) => (result.kind ?? "other") === kind);
    return own.length > 0 ? [{ kind, title: UNKNOWN_TITLE[kind], results: own }] : [];
  });
}

const resultSchema = z.discriminatedUnion("state", [
  z.object({ folder: z.string(), state: z.literal("stale"), newFiles: z.number(), more: z.boolean() }),
  z.object({ folder: z.string(), state: z.literal("current") }),
  z.object({
    folder: z.string(),
    state: z.literal("unknown"),
    reason: z.string(),
    // A kind a newer PC adds is an "other" here.
    kind: z.enum(UNKNOWN_KINDS).optional().catch(undefined),
    page: z.string().optional().catch(undefined),
  }),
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
    at: z.number().optional().catch(undefined),
    results: z.array(z.unknown()).transform(knownResults),
  }),
]);

/** The results in what was sent or saved that this version understands. */
export function knownResults(results: readonly unknown[]): CheckResult[] {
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

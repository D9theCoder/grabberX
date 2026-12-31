/**
 * What the PC answered last, kept on the phone so that a restart away from it shows the same as before. Each is what the
 * PC said and never what the phone worked out, and the next answer takes its place whole. Pure.
 */
import type { MobileRunSummary } from "@grabberx/shared/lib/mobile-downloads";
import type { DuplicateScan } from "@grabberx/shared/lib/duplicates";
import { accountStatesSchema, duplicateScanSchema, settingsSchema, updatesStateSchema } from "./api";
import type { AccountState, History, PcSettings, UpdatesState } from "./api";
import { STATUS_WORD } from "./runs";

export interface Answers {
  history: History;
  "account-states": AccountState[] | null;
  updates: UpdatesState;
  settings: PcSettings;
  /** Only one that is done. */
  duplicates: DuplicateScan;
}
export type AnswerName = keyof Answers;
export const ANSWER_NAMES: readonly AnswerName[] = ["history", "account-states", "updates", "settings", "duplicates"];

const isRun = (value: unknown): value is MobileRunSummary => {
  const run = value as Partial<MobileRunSummary> | null;
  return (
    typeof run?.id === "string" &&
    typeof run.account === "string" &&
    Object.keys(STATUS_WORD).some((status) => status === run.status) &&
    [run.counts?.saved, run.counts?.skipped, run.counts?.failed].every((count) => typeof count === "number")
  );
};

const parsers: { [Name in AnswerName]: (value: unknown) => Answers[Name] | undefined } = {
  history: (value) => {
    const { runs, total } = (value ?? {}) as Partial<History>;
    return Array.isArray(runs) ? { runs: runs.filter(isRun), total: typeof total === "number" ? total : null } : undefined;
  },
  "account-states": (value) => accountStatesSchema.safeParse(value).data,
  updates: (value) => updatesStateSchema.safeParse(value).data,
  duplicates: (value) => {
    const scan = duplicateScanSchema.safeParse(value).data;
    return scan?.state === "done" ? scan : undefined;
  },
  settings: (value) => settingsSchema.safeParse(value).data as PcSettings | undefined,
};

/** Undefined for a file that is missing, damaged or from a version that wrote something else. */
export function parseAnswer<Name extends AnswerName>(name: Name, text: string | null): Answers[Name] | undefined {
  if (text === null) return undefined;
  try {
    return parsers[name](JSON.parse(text));
  } catch {
    return undefined;
  }
}

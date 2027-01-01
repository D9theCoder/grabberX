/** Check for updates on the phone itself (ADR-58): whom it asks, what the answers mean, and which of two checks is shown. Pure. */
import { pickErrorKind } from "@grabberx/shared/lib/error-kind";
import { classifyError } from "@grabberx/shared/lib/parse-line";
import type { PhoneAccount } from "@grabberx/shared/lib/phone-downloads";
import { clockTime, siteName } from "@grabberx/shared/lib/request-site";
import { isSinglesFolder } from "@grabberx/shared/lib/singles";
import type { ErrorKind, JobSpec } from "@grabberx/shared/lib/spec";
import { NEW_FILES_CAP } from "@grabberx/shared/lib/update-check";
import type { CheckOutcome, CheckResult, UnknownKind, UpdateCheckState } from "@grabberx/shared/lib/update-check";
import type { PhoneCheck, PhoneCheckFacts, PhoneCheckRow, PhoneJob } from "../../modules/phone-downloads";
import { accountOnPc } from "./phone-folder";

const sameFolder = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Every account an update or a check without names is for: all the phone knows but the paused ones, each once. */
export function accountsHere(accounts: readonly Pick<PhoneAccount, "folder" | "paused">[], files: readonly { folder: string }[]): string[] {
  const folders = new Map<string, string>();
  const paused = new Set(accounts.filter((account) => account.paused).map(({ folder }) => folder.toLowerCase()));
  for (const { folder } of [...accounts, ...files]) {
    const key = folder.toLowerCase();
    if (!paused.has(key) && !isSinglesFolder(folder) && !folders.has(key)) folders.set(key, folder);
  }
  return [...folders.values()];
}

/** Why this phone can't ask about the account at all; null when it can. `signIn`: the site it has to sign in to first. */
export function whyNotChecked(spec: Pick<JobSpec, "site"> | null, signIn: { label: string } | null): CheckOutcome | null {
  if (!spec) return { state: "unknown", kind: "noSite", reason: "This phone doesn't know which account this is." };
  if (spec.site === "pixiv") return { state: "unknown", kind: "other", reason: "Only your PC can check Pixiv." };
  if (signIn) return { state: "unknown", kind: "auth", reason: `Sign in to ${signIn.label} on this phone.` };
  return null;
}

const UNKNOWN: Partial<Record<ErrorKind, { kind: UnknownKind; reason: string }>> = {
  auth: { kind: "auth", reason: "The site asked you to sign in again." },
  notFound: { kind: "notFound", reason: "The account wasn't found." },
  rateLimit: { kind: "rateLimit", reason: "The site is limiting requests. Check again later." },
  unsupported: { kind: "unsupported", reason: "No photos or videos were found on the page." },
  browserCheck: { kind: "browserCheck", reason: "The site checks for a real person. Download it once to pass the check." },
  otherAccount: { kind: "other", reason: "This username now belongs to another account." },
};

/** What gallery-dl's answer says of the account, as the PC's own check has it. */
export function outcomeOf({ found = 0, full, limited, timedOut, failed, errors = [], problem }: PhoneCheckFacts): CheckOutcome {
  if (found > 0) return { state: "stale", newFiles: Math.min(found, NEW_FILES_CAP), more: Boolean(full || limited || timedOut || failed) };
  if (limited) return { state: "unknown", ...UNKNOWN.rateLimit! };
  if (timedOut) return { state: "unknown", kind: "timeout", reason: "The site took too long to answer." };
  if (problem) return { state: "unknown", kind: "other", reason: problem };
  if (!failed) return { state: "current" };
  const kind = pickErrorKind(new Set(errors.flatMap((line) => classifyError(line) ?? [])));
  return { state: "unknown", ...(UNKNOWN[kind] ?? { kind: "other", reason: "The check didn't finish." }) };
}

const resultOf = ({ folder, outcome, facts }: PhoneCheckRow): CheckResult => ({ folder, ...(outcome ?? outcomeOf(facts ?? {})) });

type JobSeen = Pick<PhoneJob, "folder" | "createdAt"> & { spec: Pick<JobSpec, "simulate"> };

/** The phone's own check, in the form of the PC's. Null when there was none. */
export function phoneCheckState(check: PhoneCheck | null, accounts: readonly PhoneAccount[]): UpdateCheckState | null {
  if (!check) return null;
  // Its archive on the PC changed since, or the PC has no such account any more: what was found is about something else.
  const isOld = ({ folder, stamp }: PhoneCheckRow) => stamp !== "" && accounts.length > 0 && accountOnPc(accounts, folder)?.stamp !== stamp;
  const results = check.rows.filter((row) => !isOld(row)).map(resultOf);
  const { total, checked } = check;
  if (check.status === "done") return { status: "done", total, checked, cancelled: check.cancelled ?? false, ...(check.at ? { at: check.at } : {}), results };
  const { waiting } = check;
  return {
    status: "checking",
    total,
    checked,
    ...(check.current ? { current: check.current } : {}),
    ...(waiting ? { waiting: { site: siteName(waiting.site), until: clockTime(waiting.until) } } : {}),
    results,
  };
}

/** The PC's check, less the accounts this phone began to update since: the PC hears of that only later. */
export function withoutUpdated(state: UpdateCheckState | null, jobs: readonly JobSeen[]): UpdateCheckState | null {
  if (state?.status !== "done" || state.at === undefined) return state;
  const { at } = state;
  const results = state.results.filter(({ folder }) => !jobs.some((job) => !job.spec.simulate && job.createdAt > at && sameFolder(job.folder, folder)));
  return results.length === state.results.length ? state : { ...state, results };
}

export type CheckedBy = "pc" | "phone";

/**
 * The one check to show, so that two never mix: the one that goes on, and otherwise the later one. `here`: a check started
 * now would run on this phone.
 */
export function checkToShow({ pc, phone, here }: { pc: UpdateCheckState | null; phone: UpdateCheckState | null; here: boolean }): { by: CheckedBy; state: UpdateCheckState | null } {
  if (phone?.status === "checking") return { by: "phone", state: phone };
  if (pc?.status === "checking" && !here) return { by: "pc", state: pc };
  const at = (state: UpdateCheckState | null) => (state?.status === "done" ? (state.at ?? 0) : -1);
  // While the PC is away, what it last said of a check that went on then is no news.
  if (phone && at(phone) >= at(pc)) return { by: "phone", state: phone };
  if (pc?.status === "done") return { by: "pc", state: pc };
  return here ? { by: "phone", state: null } : { by: "pc", state: pc };
}

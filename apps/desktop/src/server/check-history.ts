import "server-only";
import { join } from "node:path";
import type { JobSpec, Run } from "@grabberx/shared/lib/spec";
import { enrichLibraryEntry, folderKey, runsForFolder } from "@/lib/update-spec";
import { knownResults } from "@/lib/update-check";
import type { CheckResult } from "@/lib/update-check";
import { storiesOf, takesPosts } from "@grabberx/shared/lib/stories";
import type { Opens, StoryTimes } from "@/lib/update-pace";
import { serial } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, readJson, writeAtomic } from "@/server/store";

/**
 * When each account was last known to be up to date, how often it is opened, the List's last members, and the check
 * that was under way, in `update-checks.json`. It decides who is asked first and how soon an account is asked again.
 */

export interface AccountCheck extends StoryTimes {
  /** Last known to be up to date, from any source. */
  checkedAt?: number;
  /** The same, from a request about this account alone rather than from a List. */
  directAt?: number;
  /** When its highlights were last read. They stay, so they wait their turn as posts do. */
  highlightsAt?: number;
}

/** A check that had not finished: what it found, and who was left. */
export interface PendingCheck {
  startedAt: number;
  total: number;
  folders: string[];
  results: CheckResult[];
  /** How many it had answered. Fewer than `results` when only some accounts were checked again. */
  done?: number;
  /** The user picked these accounts, so a paused one is asked too. */
  chosen?: boolean;
}

/** What the last check found, so a restart doesn't empty the list. */
export interface LastCheck {
  at: number;
  total: number;
  checked: number;
  cancelled: boolean;
  results: CheckResult[];
}

export interface CheckHistory {
  accounts: Record<string, AccountCheck>;
  opens?: Record<string, Opens>;
  members?: { list: string; at: number; names: string[] };
  pending?: PendingCheck;
  last?: LastCheck;
}

const state = () => globalSingleton("check-history", () => ({ write: serial() }));
const file = () => join(gatherHome(), "update-checks.json");
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export async function readCheckHistory(): Promise<CheckHistory> {
  const json = await readJson(file());
  if (!isRecord(json)) return { accounts: {} };
  const { accounts, opens, members, pending, last } = json as unknown as CheckHistory;
  return {
    accounts: isRecord(accounts) ? accounts : {},
    ...(isRecord(opens) ? { opens } : {}),
    ...(isRecord(members) && Array.isArray(members.names) ? { members } : {}),
    ...(isRecord(pending) && Array.isArray(pending.folders) && Array.isArray(pending.results) ? { pending } : {}),
    ...(isRecord(last) && typeof last.at === "number" && Array.isArray(last.results) ? { last: { ...last, results: knownResults(last.results) } } : {}),
  };
}

/** Best effort: without it an account is only asked sooner than it had to be. */
export function changeCheckHistory(change: (history: CheckHistory) => void): Promise<void> {
  return state()
    .write(async () => {
      const history = await readCheckHistory();
      change(history);
      await writeAtomic(file(), JSON.stringify(history));
    })
    .catch((error: unknown) => console.warn("grabberX: could not save the update checks.", error));
}

/** The time an account's place in line goes by: of its posts, else of its stories, else of its highlights. */
export function lookedAt(known: AccountCheck, spec: Pick<JobSpec, "content">): number | undefined {
  if (takesPosts(spec)) return known.checkedAt;
  return storiesOf(spec).includes("stories") ? known.storiesAt : known.highlightsAt;
}

/** Adds what the run history knows: a finished update of the whole account is a request about this account alone. */
export function checkedOf(history: CheckHistory, folder: string, runs: readonly Run[]): AccountCheck {
  const saved = history.accounts[folderKey(folder)] ?? {};
  const { checkedAt = 0, directAt = 0 } = saved;
  const real = runsForFolder(folder, runs).filter((run) => !run.spec.simulate);
  // A run of stories alone says nothing about the posts, nor hides what the one before it said.
  const own = real.find((run) => takesPosts(run.spec));
  // The time it started: a post made while it ran may be missing from it.
  const ranAt = own && enrichLibraryEntry({ folder, layout: "unknown" }, [own]).upToDate ? Date.parse(own.startedAt ?? "") || 0 : 0;
  const direct = Math.max(directAt, ranAt);
  const known = Math.max(checkedAt, direct);
  const whole = real.filter(({ spec }) => !spec.dateFrom && !spec.dateTo && spec.advanced.range === undefined);
  const storied = whole.filter((run) => storiesOf(run.spec).includes("stories"));
  const wasRead = (run: Run) => run.status === "done" && !run.storyError;
  const newest = (from: readonly Run[], before = 0) => Math.max(before, ...from.map((run) => Date.parse(run.startedAt ?? "") || 0));
  const storiesAt = newest(storied.filter(wasRead), saved.storiesAt);
  const storiesTriedAt = newest(storied, Math.max(storiesAt, saved.storiesTriedAt ?? 0));
  const highlightsAt = newest(whole.filter((run) => storiesOf(run.spec).includes("highlights") && wasRead(run)), saved.highlightsAt);
  return {
    ...(known ? { checkedAt: known } : {}),
    ...(direct ? { directAt: direct } : {}),
    ...(storiesAt ? { storiesAt } : {}),
    ...(storiesTriedAt ? { storiesTriedAt } : {}),
    ...(highlightsAt ? { highlightsAt } : {}),
  };
}

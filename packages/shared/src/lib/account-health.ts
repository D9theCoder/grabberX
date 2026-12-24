/** What the Library says is wrong with an account, read from its latest real run. */
import type { AccountHealth, ErrorKind, Run } from "./spec";
import { takesPosts } from "./stories";

/**
 * Null when the run says nothing is wrong. What the run learned about the account itself comes first; then why the
 * run failed, as far as signing in again or waiting would fix it.
 */
export function healthOf(
  run: Pick<Run, "status" | "errorKind" | "accountProblem" | "counts"> | undefined,
  /** False for a run of one post or a date range: a post that wasn't found says nothing about its account. */
  wholeAccount = true,
): AccountHealth | null {
  if (!run) return null;
  if (run.accountProblem) return run.accountProblem;
  if (run.status === "failed") {
    if (run.errorKind === "notFound") return wholeAccount ? "missing" : "failed";
    if (run.errorKind === "otherAccount") return "reused";
    if (run.errorKind === "auth") return "signIn";
    if (run.errorKind === "rateLimit") return "limited";
    return "failed";
  }
  return run.status === "done" && run.counts.failed > 0 ? "failed" : null;
}

/** Why a run couldn't read the stories, whether it was after the posts too or only after them. */
export function storyErrorOf(run: Pick<Run, "status" | "errorKind" | "storyError" | "spec">): ErrorKind | undefined {
  return run.storyError ?? (run.status === "failed" && !takesPosts(run.spec) ? run.errorKind : undefined);
}

export const ACCOUNT_HEALTHS = ["private", "missing", "suspended", "reused", "signIn", "limited", "failed", "storySignIn"] as const satisfies readonly AccountHealth[];

export interface HealthCopy {
  /** A row's status, a few words. */
  short: string;
  /** What it means and what to do, a sentence or two. */
  long: string;
}

export const HEALTH_COPY: Record<AccountHealth, HealthCopy> = {
  private: {
    short: "Went private",
    long: "Its posts are protected now. Updates find nothing until the account signed in on the PC follows it.",
  },
  missing: {
    short: "Not found, renamed?",
    long: "The site couldn't find this handle. The account may have a new name, or it was deleted.",
  },
  suspended: {
    short: "Suspended or removed",
    long: "The site says the account is suspended, deactivated or taken down.",
  },
  reused: {
    short: "Username now someone else's",
    long: "This username belongs to another account by now, so nothing of theirs was added here. If the account has a new username, set it with Set account in the album's menu.",
  },
  signIn: {
    short: "Needs sign-in",
    long: "The site asked for a login. Sign in to it in the browser the PC takes cookies from, then update again.",
  },
  limited: {
    short: "Rate limited",
    long: "The site was limiting requests. The next update usually works.",
  },
  storySignIn: {
    short: "Stories need sign-in",
    long: "Its posts are up to date, but the site shows stories only to someone who is signed in. Sign in to it in the browser the PC takes cookies from, then update again.",
  },
  failed: {
    short: "Failed",
    long: "The last update failed. Its run in History has the details.",
  },
};

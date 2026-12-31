import { useEffect, useMemo, useRef } from "react";
import { updatesOverview } from "@grabberx/shared/lib/update-check";
import { fetchUpdates } from "../core/api";
import type { AccountState } from "../core/api";
import { checkToShow, phoneCheckState, withoutUpdated } from "../core/phone-check";
import { ACTIVE_POLL_MS } from "../core/runs";
import { withQueuedState } from "../core/pc-queue";
import { useQueue } from "./pc-queue";
import { usePhone } from "./phone";
import { useAccountRuns } from "./use-account-runs";
import { useKeptPc } from "./use-pc";
import { useUpdatesHere } from "./use-updates-here";

/** How often the Library looks again while no check is running: often enough for its Updates badge. */
const QUIET_POLL_MS = 15_000;

/**
 * The last Check for updates, of the PC or of this phone, and each account's state, with what either is updating now: the
 * Updates screen's lists and the count on the Library's Updates button. What the PC said last of an account stands until it
 * is in reach again; what it never said is known from the phone's own list.
 */
export function useUpdates() {
  const updates = useKeptPc("updates", fetchUpdates, (data) => (data?.check?.status === "checking" ? ACTIVE_POLL_MS : QUIET_POLL_MS));
  const { runs, reload: reloadRuns } = useAccountRuns();
  const phone = usePhone();
  const here = useUpdatesHere();
  const queue = useQueue();
  const said = updates.data?.accounts ?? null;
  // With what was changed here while the PC was away.
  const accounts = useMemo(() => said && said.map((state) => withQueuedState(state, queue)), [said, queue]);
  // A finished run takes its account off the PC's list of new posts: asked again at once rather than at the next poll.
  const runsBefore = useRef(runs);
  const reloadUpdates = updates.reload;
  useEffect(() => {
    const ended = [...runsBefore.current.keys()].some((account) => !runs.has(account));
    runsBefore.current = runs;
    if (ended) void reloadUpdates();
  }, [runs, reloadUpdates]);
  // Kept by what it holds, not by each poll's new array, so the Library's covers don't all draw again every poll.
  const known: readonly Pick<AccountState, "folder" | "paused">[] = accounts ?? phone.accounts;
  const pausedKey = known
    .filter((state) => state.paused)
    .map((state) => state.folder)
    .join("\n");
  const paused = useMemo<ReadonlySet<string>>(() => new Set(pausedKey ? pausedKey.split("\n") : []), [pausedKey]);
  const pcCheck = updates.data?.check ?? null;
  const jobs = phone.state?.jobs;
  const { by: checkedBy, state: check } = useMemo(
    () => checkToShow({ pc: withoutUpdated(pcCheck, jobs ?? []), phone: phoneCheckState(phone.check, phone.accounts), here }),
    [pcCheck, jobs, phone.check, phone.accounts, here],
  );
  const overview = useMemo(() => (check ? updatesOverview(check, runs.keys(), paused) : null), [check, runs, paused]);
  /** Accounts with new posts that nothing is downloading yet, and those being updated now. */
  const count = (overview?.waiting.length ?? 0) + runs.size;
  /** Whether there is a list of accounts to show at all, from either of the two. */
  const isKnown = accounts !== null || phone.accounts.length > 0 || phone.files.length > 0;
  return { updates, check, checkedBy, accounts, isKnown, paused, overview, runs, reloadRuns, count };
}

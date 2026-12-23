import { useEffect, useMemo, useRef } from "react";
import { updatesOverview } from "@grabberx/shared/lib/update-check";
import { fetchUpdates } from "../core/api";
import { ACTIVE_POLL_MS } from "../core/runs";
import { useAccountRuns } from "./use-account-runs";
import { usePc } from "./use-pc";

/** How often the Library looks again while no check is running: often enough for its Updates badge. */
const QUIET_POLL_MS = 15_000;

/**
 * The PC's Check for updates and each account's state, with what the PC or this phone is updating now: the Updates
 * screen's lists and the count on the Library's Updates button.
 */
export function useUpdates() {
  const updates = usePc("updates", fetchUpdates, (data) => (data?.check?.status === "checking" ? ACTIVE_POLL_MS : QUIET_POLL_MS));
  const { runs, reload: reloadRuns } = useAccountRuns();
  const accounts = updates.data?.accounts ?? null;
  // A finished run takes its account off the PC's list of new posts: asked again at once rather than at the next poll.
  const runsBefore = useRef(runs);
  const reloadUpdates = updates.reload;
  useEffect(() => {
    const ended = [...runsBefore.current.keys()].some((account) => !runs.has(account));
    runsBefore.current = runs;
    if (ended) void reloadUpdates();
  }, [runs, reloadUpdates]);
  // Kept by what it holds, not by each poll's new array, so the Library's covers don't all draw again every poll.
  const pausedKey = (accounts ?? [])
    .filter((state) => state.paused)
    .map((state) => state.folder)
    .join("\n");
  const paused = useMemo<ReadonlySet<string>>(() => new Set(pausedKey ? pausedKey.split("\n") : []), [pausedKey]);
  const check = updates.data?.check ?? null;
  const overview = useMemo(() => (check ? updatesOverview(check, runs.keys(), paused) : null), [check, runs, paused]);
  /** Accounts with new posts that nothing is downloading yet, and those being updated now. */
  const count = (overview?.waiting.length ?? 0) + runs.size;
  return { updates, check, accounts, paused, overview, runs, reloadRuns, count };
}

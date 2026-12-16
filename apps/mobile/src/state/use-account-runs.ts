import { useMemo, useRef } from "react";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import type { RunStatus } from "@grabberx/shared/lib/spec";
import { fetchDownloads } from "../core/api";
import { ACTIVE_POLL_MS, IDLE_POLL_MS, recentRuns } from "../core/runs";
import { usePhone } from "./phone";
import { usePc } from "./use-pc";

function sameRuns(a: ReadonlyMap<string, RunStatus>, b: ReadonlyMap<string, RunStatus>): boolean {
  if (a.size !== b.size) return false;
  for (const [account, status] of a) {
    if (b.get(account) !== status) return false;
  }
  return true;
}

/** The accounts the PC or this phone is working on right now, so their Update buttons can say so. */
export function useAccountRuns() {
  const downloads = usePc("downloads", fetchDownloads, (data) => (data && recentRuns(data.runs).active ? ACTIVE_POLL_MS : IDLE_POLL_MS));
  const jobs = usePhone().state?.jobs;
  const previous = useRef<ReadonlyMap<string, RunStatus>>(new Map());
  // Kept stable across idle polls when nothing is running, so lists don't redraw every few seconds.
  const runs = useMemo(() => {
    const all = [...(jobs ?? []).map((job) => ({ account: job.folder, status: job.status })), ...(downloads.data?.runs ?? [])];
    const next = new Map<string, RunStatus>(all.filter((run) => isActiveStatus(run.status)).map((run) => [run.account, run.status]));
    if (sameRuns(previous.current, next)) return previous.current;
    previous.current = next;
    return next;
  }, [downloads.data, jobs]);
  return { runs, reload: downloads.reload };
}

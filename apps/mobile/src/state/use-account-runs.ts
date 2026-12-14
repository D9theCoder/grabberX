import { useMemo } from "react";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import type { RunStatus } from "@grabberx/shared/lib/spec";
import { fetchDownloads } from "../core/api";
import { ACTIVE_POLL_MS, IDLE_POLL_MS, recentRuns } from "../core/runs";
import { usePc } from "./use-pc";

/** The accounts the PC is working on right now, so their Update buttons can say so. */
export function useAccountRuns() {
  const downloads = usePc("downloads", fetchDownloads, (data) => (data && recentRuns(data.runs).active ? ACTIVE_POLL_MS : IDLE_POLL_MS));
  const runs = useMemo(
    () => new Map<string, RunStatus>(downloads.data?.runs.filter((run) => isActiveStatus(run.status)).map((run) => [run.account, run.status])),
    [downloads.data],
  );
  return { runs, reload: downloads.reload };
}

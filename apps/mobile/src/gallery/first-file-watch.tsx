import { useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { stopPhoneJob } from "../../modules/phone-downloads";
import { fetchDownloads, stopOwnRun } from "../core/api";
import { ACTIVE_POLL_MS } from "../core/runs";
import { dropFirstFileAsks, firstFileDue, useFirstFileAsks } from "../state/first-file-ask";
import type { WatchedRun } from "../state/first-file-ask";
import { useLibrary } from "../state/library-context";
import { usePhone } from "../state/phone";
import { confirm } from "../ui/overlays";

/** The PC's runs, read only while an update on it waits for its first file. */
function usePcRuns(watching: boolean): WatchedRun[] {
  const { session } = useLibrary();
  const [runs, setRuns] = useState<WatchedRun[]>([]);
  useEffect(() => {
    if (!watching || !session) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      clearTimeout(timer);
      try {
        const data = await fetchDownloads(session);
        if (alive) setRuns(data.runs.map((run) => ({ id: run.id, status: run.status, saved: run.counts.saved })));
      } catch {
        // The PC may be away for a moment; the next read tries again.
      }
      if (alive && AppState.currentState === "active") timer = setTimeout(() => void tick(), ACTIVE_POLL_MS);
    };
    void tick();
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") void tick();
    });
    return () => {
      alive = false;
      clearTimeout(timer);
      subscription.remove();
    };
  }, [watching, session]);
  return runs;
}

/** Asks "stop here or keep going?" once an update started with "Ask me after the first file" has saved one. */
export function FirstFileWatch() {
  const asks = useFirstFileAsks();
  const { session } = useLibrary();
  const jobs = usePhone().state?.jobs;
  const pcRuns = usePcRuns(asks.some((ask) => !ask.here));
  const runs = useMemo(
    () => [...pcRuns, ...(jobs ?? []).map((job) => ({ id: job.id, status: job.status, saved: job.saved }))],
    [pcRuns, jobs],
  );
  const asked = useRef(new Set<string>());
  const [now, setNow] = useState(() => Date.now());

  // Wakes now and then, so an ask whose run never showed up is dropped even when nothing else changes.
  useEffect(() => {
    if (asks.length === 0) return;
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, [asks.length]);

  const { due, gone } = useMemo(() => firstFileDue(asks, runs, now), [asks, runs, now]);

  useEffect(() => {
    dropFirstFileAsks(gone);
  }, [gone]);

  useEffect(() => {
    if (!due || asked.current.has(due.runId)) return;
    asked.current.add(due.runId);
    const { runId, folder, here } = due;
    confirm({
      title: `First file from ${folder} is in`,
      body: "Stop the update here, or keep going and get the rest of it.",
      action: "Stop here",
      cancel: "Keep going",
      onConfirm: () => {
        dropFirstFileAsks([runId]);
        const stop = here ? stopPhoneJob(runId) : session ? stopOwnRun(session, runId) : Promise.reject(new Error("Not paired."));
        void Promise.resolve(stop).catch((error) => console.warn("Couldn't stop the update.", error));
      },
      onCancel: () => dropFirstFileAsks([runId]),
    });
  }, [due, session]);

  return null;
}

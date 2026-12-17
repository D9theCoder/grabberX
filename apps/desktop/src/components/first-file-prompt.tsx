"use client";

import { useEffect, useState, useTransition } from "react";
import { stopRun } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { LookDialog } from "@/components/ui/look-dialog";
import { dropFirstFileAsks, FIRST_FILE_ASK_EVENT, readFirstFileAsks } from "@/lib/first-file-ask";
import type { FirstFileAsk } from "@/lib/first-file-ask";
import { notifyRunsChanged } from "@/lib/task-list";
import type { TaskSummary } from "@/lib/task-list";

/** A run that was just queued can be missing from the first task list read after it; give it this long to show up. */
const SHOW_UP_MS = 30_000;

/**
 * Asks once the first file of an update started with "Ask me after the first file" is saved: stop the update
 * there, or keep going. Lives in the Updates menu, which already follows every run.
 */
export function FirstFilePrompt({ tasks }: { tasks: TaskSummary[] }) {
  const [asks, setAsks] = useState<FirstFileAsk[]>([]);
  const [stopping, startStopping] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const load = () => setAsks(readFirstFileAsks());
    load();
    window.addEventListener(FIRST_FILE_ASK_EVENT, load);
    window.addEventListener("storage", load);
    return () => {
      window.removeEventListener(FIRST_FILE_ASK_EVENT, load);
      window.removeEventListener("storage", load);
    };
  }, []);

  // Runs that ended, or never showed up, are dropped without asking.
  useEffect(() => {
    const now = Date.now();
    const gone = asks.filter((ask) => !tasks.some((task) => task.id === ask.runId) && now - ask.at > SHOW_UP_MS).map((ask) => ask.runId);
    dropFirstFileAsks(gone);
  }, [asks, tasks]);

  const due = asks
    .map((ask) => ({ ask, task: tasks.find((task) => task.id === ask.runId) }))
    .find(({ task }) => task !== undefined && task.saved > 0 && task.status === "running");

  // Holds the last one while the dialog fades out.
  const [shown, setShown] = useState(due ?? null);
  if (due && due.ask.runId !== shown?.ask.runId) setShown(due);

  function keepGoing() {
    if (!due) return;
    setProblem(null);
    dropFirstFileAsks([due.ask.runId]);
  }

  function stop() {
    if (!due) return;
    const { runId } = due.ask;
    setProblem(null);
    startStopping(async () => {
      try {
        const result = await stopRun(runId);
        if (!result.ok) {
          setProblem(result.error);
          return;
        }
        dropFirstFileAsks([runId]);
        notifyRunsChanged();
      } catch {
        setProblem("The update couldn't be stopped. Stop it from the Updates menu.");
      }
    });
  }

  const folder = shown?.ask.folder ?? "";
  const saved = shown?.task?.saved ?? 1;
  return (
    <LookDialog open={due !== undefined} title={`First file from ${folder} is in`} onClose={keepGoing}>
      <div className="flex flex-col gap-4">
        <p className="m-0 text-body text-ink-2">
          {saved === 1 ? "1 file is saved." : `${saved} files are saved.`} Stop the update here, or keep going and get the rest of it.
        </p>
        {problem ? (
          <p role="alert" className="m-0 text-small text-danger">
            {problem}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button disabled={stopping} onClick={keepGoing}>
            Keep going
          </Button>
          <Button variant="primary" loading={stopping} onClick={stop}>
            Stop here
          </Button>
        </div>
      </div>
    </LookDialog>
  );
}

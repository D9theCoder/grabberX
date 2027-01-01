"use client";

import { useEffect, useState } from "react";
import { RUNS_CHANGED_EVENT } from "@/lib/task-list";
import type { TaskSummary } from "@/lib/task-list";

const BUSY_POLL_MS = 2000;
const IDLE_POLL_MS = 5000;

/** The active and queued runs; null when the server didn't answer (restarting, or stopping). */
export async function fetchTasks(): Promise<TaskSummary[] | null> {
  try {
    const response = await fetch("/api/runs", { cache: "no-store" });
    return response.ok ? ((await response.json()) as { tasks: TaskSummary[] }).tasks : null;
  } catch {
    return null;
  }
}

/** Polls the queue: quickly while something runs, slowly otherwise, not at all in a hidden tab. */
export function useTasks(): TaskSummary[] {
  const [tasks, setTasks] = useState<TaskSummary[]>([]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let loading = false;
    let again = false;
    let alive = true;
    let last = "[]";

    async function load() {
      if (loading) {
        again = true;
        return;
      }
      clearTimeout(timer);
      loading = true;
      const next = await fetchTasks();
      loading = false;
      const text = next ? JSON.stringify(next) : last;
      // Same list, same object: the sidebar does not re-render every two seconds for nothing.
      if (alive && next && text !== last) {
        last = text;
        setTasks(next);
      }
      if (!alive) return;
      if (again) {
        again = false;
        void load();
        return;
      }
      if (document.visibilityState === "visible") {
        timer = setTimeout(load, last === "[]" ? IDLE_POLL_MS : BUSY_POLL_MS);
      }
    }

    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    const onChanged = () => void load();
    void load();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(RUNS_CHANGED_EVENT, onChanged);
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(RUNS_CHANGED_EVENT, onChanged);
    };
  }, []);

  return tasks;
}

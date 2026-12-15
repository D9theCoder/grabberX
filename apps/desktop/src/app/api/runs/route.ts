import { summarizeTasks } from "@/lib/task-list";
import { runQueue } from "@/server/run-queue";

export const dynamic = "force-dynamic";

/** Active and queued runs for the sidebar's task list. */
export function GET(): Response {
  const tasks = summarizeTasks(runQueue.list(), (id) => runQueue.queuePosition(id), (id) => runQueue.holdOf(id));
  return Response.json({ tasks }, { headers: { "cache-control": "no-store" } });
}

import "server-only";
import { batchFraction, batchNotice, isOwnRun } from "@/lib/queue-notice";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import type { Run } from "@grabberx/shared/lib/spec";
import { runQueue } from "@/server/run-queue";
import { globalSingleton } from "@/server/singleton";
import { enqueuedRuns } from "@/server/run-signal";
import { getRun } from "@/server/store";

const TICK_MS = 1000;

export interface NoticeDeps {
  /** The run as it is now, also once it has ended. */
  read: (id: string) => Promise<Run | null | undefined>;
  post: (message: { kind: "queue-progress"; value: number | null } | { kind: "queue-ended"; body: string }) => void;
}

/** Follows the downloads the user started, from the first until none is left, as one batch. */
export class QueueNotice {
  private batch: string[] = [];
  /** -1: no bar. */
  private shown: number | null = -1;
  private busy = false;

  constructor(private readonly deps: NoticeDeps) {}

  add(run: Run): void {
    if (isOwnRun(run)) this.batch.push(run.id);
  }

  async tick(): Promise<void> {
    if (this.busy || this.batch.length === 0) return;
    this.busy = true;
    try {
      const ids = [...this.batch];
      const runs = (await Promise.all(ids.map((id) => this.deps.read(id)))).filter((run) => run != null);
      const fraction = batchFraction(runs);
      const value = fraction === undefined ? -1 : fraction;
      if (value !== this.shown) this.deps.post({ kind: "queue-progress", value });
      this.shown = value;
      // One that was started while these were read goes on with the batch.
      if (runs.some((run) => isActiveStatus(run.status)) || this.batch.length > ids.length) return;
      this.batch = [];
      const body = batchNotice(runs);
      if (body) this.deps.post({ kind: "queue-ended", body });
    } finally {
      this.busy = false;
    }
  }
}

/** Only in the desktop app: a run from source has no shell to tell. */
export function startQueueNotice(): void {
  const { parentPort } = process as unknown as { parentPort?: { postMessage(message: unknown): void } };
  if (!parentPort) return;
  globalSingleton("queue-notice", () => {
    const notice = new QueueNotice({
      read: async (id) => runQueue.list().find((run) => run.id === id) ?? (await getRun(id)),
      post: (message) => parentPort.postMessage(message),
    });
    enqueuedRuns.on("enqueued", (run: Run) => notice.add(run));
    setInterval(() => void notice.tick().catch((error: unknown) => console.error("grabberX: could not follow the downloads.", error)), TICK_MS).unref();
    return notice;
  });
}

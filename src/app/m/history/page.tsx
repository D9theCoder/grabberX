import { HistoryScreen } from "@/components/mobile/phone/history-screen";
import { summarizeMobileRun } from "@/lib/mobile-downloads";
import { listRunsLive } from "@/server/history";
import { runQueue } from "@/server/run-queue";

export const dynamic = "force-dynamic";

/** A phone lists this many runs; the rest stay on the PC's History page. */
const PHONE_HISTORY_LIMIT = 300;

export default async function PhoneHistoryPage() {
  const runs = await listRunsLive();
  const rows = runs.slice(0, PHONE_HISTORY_LIMIT).map((run) => summarizeMobileRun(run, runQueue.queuePosition(run.id)));
  return <HistoryScreen runs={rows} total={runs.length} now={Date.now()} />;
}

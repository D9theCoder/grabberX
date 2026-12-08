import { RunDetail } from "@/app/history/run-detail";
import { listRunsLive } from "@/server/history";

export const dynamic = "force-dynamic";

export default async function HistoryPage() {
  const latest = (await listRunsLive())[0];
  // Beside the list there is room for the newest run; a narrow window shows the list alone.
  return latest ? (
    <div className="max-md:hidden">
      <RunDetail id={latest.id} />
    </div>
  ) : null;
}

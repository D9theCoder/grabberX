import type { ReactNode } from "react";
import { loadLibraryRows } from "@/app/library/library-data";
import { AutoSync } from "@/components/auto-sync";
import { HistoryList } from "@/components/history-list";
import { listRunsLive } from "@/server/history";
import { requestTime } from "@/server/request-time";
import { pageVersion } from "@/server/page-version";
import { requireSetup } from "@/server/setup";

export const dynamic = "force-dynamic";

/** The runs on the left, the chosen one on the right. */
export default async function HistoryLayout({ children }: { children: ReactNode }) {
  await requireSetup();
  // Taken before the runs are read, so a change made while reading is picked up by the next check.
  const version = await pageVersion("history");
  const [runs, rows] = await Promise.all([listRunsLive(), loadLibraryRows()]);

  return (
    <main className="md:flex md:h-dvh md:overflow-hidden">
      <AutoSync scope="history" version={version} />
      <HistoryList
        runs={runs.map(({ steps: _steps, progress: _progress, ...row }) => row)}
        rows={rows}
        now={requestTime()}
      />
      <div className="min-w-0 flex-1 md:h-full md:overflow-y-auto md:[scrollbar-gutter:stable]">{children}</div>
    </main>
  );
}

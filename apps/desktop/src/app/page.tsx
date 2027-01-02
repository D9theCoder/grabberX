import { access } from "node:fs/promises";
import { loadLibraryRows } from "@/app/library/library-data";
import { AutoSync } from "@/components/auto-sync";
import { RunScreen } from "@/components/run-screen";
import { summarizeTasks } from "@/lib/task-list";
import { requestTime } from "@/server/request-time";
import { pageVersion } from "@/server/page-version";
import { runQueue } from "@/server/run-queue";
import { requireSetup } from "@/server/setup";
import { getSettings } from "@/server/store";

// Settings and the active run change between requests; without this Next would prerender the page at build time.
export const dynamic = "force-dynamic";

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export default async function RunPage({ searchParams }: PageProps<"/">) {
  await requireSetup();
  const { account, link } = await searchParams;
  // Taken before the library is read, so a change made while reading is picked up by the next check.
  const version = await pageVersion("library");
  const settingsPromise = getSettings();
  const [settings, galleryDlFound, rows] = await Promise.all([
    settingsPromise,
    settingsPromise.then((loaded) => fileExists(loaded.galleryDlPath)),
    loadLibraryRows(),
  ]);
  const activeRun = summarizeTasks(runQueue.list(), (id) => runQueue.queuePosition(id))[0];

  return (
    <>
      <AutoSync scope="library" version={version} />
      <RunScreen
        settings={settings}
        galleryDlFound={galleryDlFound}
        initialRunId={activeRun?.id ?? null}
        initialAccount={typeof account === "string" ? account : ""}
        initialLink={typeof link === "string" ? link : undefined}
        rows={rows}
        now={requestTime()}
      />
    </>
  );
}

import { notFound } from "next/navigation";
import { RunScreen } from "@/components/mobile/phone/run-screen";
import { maskSecrets } from "@/lib/mask";
import { summarizeMobileRun } from "@/lib/mobile-downloads";
import { endMessage } from "@/lib/run-copy";
import { settingsRows } from "@/lib/run-settings";
import { getRunLive } from "@/server/history";
import { runQueue } from "@/server/run-queue";
import { getSettings, isValidRunId, readLogTail } from "@/server/store";

export const dynamic = "force-dynamic";

/** A phone screen holds far fewer lines than the desktop's 2,000; the full log stays on the PC. */
const PHONE_LOG_LINES = 400;

export default async function PhoneRunPage({ params }: PageProps<"/m/history/[id]">) {
  const { id } = await params;
  if (!isValidRunId(id)) notFound();
  const [run, settings, tail] = await Promise.all([getRunLive(id), getSettings(), readLogTail(id)]);
  if (!run) notFound();

  const lines = tail.text.split(/\r?\n/).filter(Boolean).slice(-PHONE_LOG_LINES);
  const outcome = endMessage(run, settings.galleryDlPath);
  return (
    <RunScreen
      run={summarizeMobileRun(run, runQueue.queuePosition(run.id))}
      outcome={outcome}
      // Settings travel over the network to the phone, so a proxy password or header in them is masked.
      settings={settingsRows(run).map(([term, value]) => [term, maskSecrets(value)] as [string, string])}
      log={lines.length > 0 ? maskSecrets(lines.join("\n")).split("\n") : []}
      now={Date.now()}
    />
  );
}

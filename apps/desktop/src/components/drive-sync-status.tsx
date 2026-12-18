import { Button, SwapLabel } from "@/components/ui/button";
import { ProgressBar } from "@/components/ui/progress-bar";
import { cn } from "@/lib/cn";
import { driveSyncView } from "@grabberx/shared/lib/drive";
import type { DriveStatus } from "@grabberx/shared/lib/drive";
import { formatCount } from "@grabberx/shared/lib/format";

/**
 * What Drive sync is doing, as the Download page shows a run: what, which file, how far, and the totals. It is read
 * again every few seconds, so each line keeps its place whether or not it has something to say.
 */
export function DriveSyncStatus({
  status,
  busy,
  starting,
  onPause,
  onSync,
}: {
  status: DriveStatus | null;
  busy: boolean;
  /** "Sync now" is being handed over. */
  starting: boolean;
  onPause: (paused: boolean) => void;
  onSync: () => void;
}) {
  const view = status ? driveSyncView(status) : null;
  const connected = status?.auth.connected === true && !status.auth.expired;
  const percent = view?.progress ? Math.floor(view.progress.fraction * 100) : null;
  const line = view?.activity ?? view?.detail;

  return (
    <div data-group-text className="flex flex-col gap-2.5 px-3.5 py-3 glass:px-4.5">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <p aria-live="polite" title={view?.headline} className={cn("m-0 min-w-0 truncate font-medium", view?.failed ? "text-danger" : "text-ink")}>
          {view?.headline ?? "Checking Google Drive…"}
        </p>
        {connected ? (
          <span className="flex flex-none gap-2">
            <Button disabled={busy} onClick={() => onPause(!status.paused)}>
              <SwapLabel others={["Pause", "Resume"]}>{status.paused ? "Resume" : "Pause"}</SwapLabel>
            </Button>
            <Button loading={starting} disabled={busy || status.paused || status.state === "syncing"} onClick={onSync}>
              Sync now
            </Button>
          </span>
        ) : null}
      </div>
      <p title={line ?? undefined} className="m-0 min-h-4 truncate text-small text-ink-2 tabular-nums">
        {line}
      </p>
      <div className={cn("min-h-1.5", percent === null && "invisible")}>
        <ProgressBar label="Files uploaded" percent={percent ?? 0} />
      </div>
      <p className="m-0 flex min-h-4 flex-wrap gap-x-5 text-small text-ink-2 tabular-nums">
        {view && connected ? (
          <>
            <span>
              <Figure value={view.counts.onDrive} /> on Drive
            </span>
            <span>
              <Figure value={view.counts.waiting} /> waiting
            </span>
            <span>
              <Figure value={view.counts.driveOnly} /> Drive-only
            </span>
          </>
        ) : null}
        {view?.progress ? (
          <span className="ml-auto">
            <Figure value={view.progress.done} /> of {formatCount(view.progress.total)} files · {percent}%
          </span>
        ) : null}
      </p>
    </div>
  );
}

const Figure = ({ value }: { value: number }) => <span className="font-semibold text-ink">{formatCount(value)}</span>;

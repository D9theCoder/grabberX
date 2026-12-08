"use client";

import Link from "next/link";
import { ChevronIcon } from "@/components/icons";
import { RunProgressView } from "@/components/run-progress";
import { Status } from "@/components/ui/status";
import { formatCount, formatRelative } from "@/lib/format";
import type { MobileRunSummary } from "@/lib/mobile-downloads";
import { isActiveStatus } from "@/lib/run-copy";

const MEDIA_WORDS = { images: "Images", videos: "Videos", all: "Images and videos" } as const;

/** What a run downloads and when, in one quiet line. */
export function runLine(run: MobileRunSummary, now: number): string {
  const parts: string[] = [run.postId ? `Post ${run.postId}` : MEDIA_WORDS[run.media]];
  if (run.simulate) parts.push("Preview");
  if (run.scheduled) parts.push("Scheduled");
  if (run.status === "queued") parts.push(run.position > 0 ? `#${run.position} in line` : "Waiting");
  else if (isActiveStatus(run.status) && run.steps > 1 && run.step) parts.push(`${run.step} ${run.stepIndex + 1} of ${run.steps}`);
  else {
    const at = run.endedAt ?? run.startedAt;
    if (at) parts.push(formatRelative(at, new Date(now)));
  }
  return parts.join(" · ");
}

/** The runs as tappable rows: account and status, what and when, counts, and live progress while one runs. */
export function PhoneRunList({ runs, now, empty }: { runs: MobileRunSummary[]; now: number; empty: string }) {
  if (runs.length === 0) return <p className="m-0 py-6 text-body text-ink-2">{empty}</p>;
  return (
    <ul className="m-0 list-none overflow-hidden rounded-lg bg-sunken p-0 [&>*+*]:border-t [&>*+*]:border-line">
      {runs.map((run) => {
        const active = isActiveStatus(run.status);
        const { saved, skipped, failed } = run.counts;
        return (
          <li key={run.id}>
            <Link
              href={`/m/history/${encodeURIComponent(run.id)}`}
              aria-label={`${run.account}, ${run.status}`}
              className="flex items-center gap-3 px-3.5 py-3 transition-colors duration-120 active:bg-fill"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate text-body font-medium">{run.account}</span>
                  <Status state={run.status} className="flex-none" />
                </span>
                <span className="truncate text-small text-ink-2">{runLine(run, now)}</span>
                {saved + skipped + failed > 0 ? (
                  <span className="flex gap-3 text-small text-ink-2 tabular-nums">
                    <span>
                      <span className="font-semibold text-ink">{formatCount(saved)}</span> saved
                    </span>
                    {skipped > 0 ? <span>{formatCount(skipped)} skipped</span> : null}
                    {failed > 0 ? <span className="text-danger">{formatCount(failed)} failed</span> : null}
                  </span>
                ) : null}
                {active ? (
                  <span className="mt-1 block">
                    <RunProgressView progress={run.progress} active />
                  </span>
                ) : null}
              </span>
              <ChevronIcon aria-hidden="true" className="size-4 flex-none text-ink-3" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

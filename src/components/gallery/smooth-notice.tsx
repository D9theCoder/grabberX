"use client";

import Link from "next/link";
import { useState } from "react";
import type { ReactNode } from "react";
import type { SmoothState } from "@/components/gallery/use-smooth-video";
import type { SmoothItem } from "@grabberx/shared/lib/smooth-cache";
import { formatLeft } from "@grabberx/shared/lib/smooth-cache";
import type { ActionResult } from "@grabberx/shared/lib/spec";

const ACTION = "flex-none rounded-full bg-on-stage/15 px-3 py-1 text-small font-medium text-on-stage hover:bg-on-stage/25";

export interface SmoothNoticeProps {
  state: SmoothState;
  job: SmoothItem | null;
  onProcess: () => Promise<ActionResult<null>>;
  onStop: () => Promise<void>;
}

/**
 * Over the picture, for a video an AI engine has yet to process. One width whatever it says, so nothing in it moves as
 * the numbers change.
 */
export function SmoothNotice({ state, job, onProcess, onStop }: SmoothNoticeProps) {
  const [error, setError] = useState<string | null>(null);
  if (state !== "setup" && state !== "unprocessed" && state !== "processing") return null;

  const process = () => {
    setError(null);
    void onProcess().then((result) => setError(result.ok ? null : result.error));
  };
  const button = (label: string, onClick: () => void) => (
    <button type="button" onClick={onClick} className={ACTION}>
      {label}
    </button>
  );

  let title: string;
  let detail: string;
  let action: ReactNode;
  let progress: number | null = null;
  if (state === "setup") {
    title = "The AI engine isn't set up";
    detail = "RIFE and EMA-VFI need it.";
    action = (
      <Link href="/settings?tab=motion" className={ACTION}>
        Set up
      </Link>
    );
  } else if (state === "unprocessed" || !job) {
    title = "Not processed yet";
    detail = error ?? "Plays smoothly once it is processed.";
    action = button("Process", process);
  } else if (job.state === "failed") {
    title = "Couldn't process this video";
    detail = error ?? job.note ?? "Try again.";
    action = button("Try again", process);
  } else if (job.state === "waiting") {
    title = "Waiting to be processed";
    detail = "Starts after the video ahead of it.";
    action = button("Cancel", () => void onStop());
  } else {
    title = `Processing, ${Math.floor(job.progress * 100)}%`;
    detail = job.note ?? [job.madeWith, formatLeft(job.left)].filter(Boolean).join(", ");
    progress = job.progress;
    action = button("Stop", () => void onStop());
  }

  return (
    <div
      role="status"
      data-viewer-part="smooth"
      className="absolute top-3 left-1/2 z-20 w-88 max-w-[calc(100%-1.5rem)] -translate-x-1/2 overflow-hidden rounded-xl bg-stage/85 text-on-stage"
    >
      <div className="flex items-center gap-3 py-2.5 pr-2.5 pl-3.5">
        <div className="min-w-0 flex-1">
          <p className="m-0 text-label font-semibold tabular-nums">{title}</p>
          <p className="m-0 text-small break-words text-on-stage/75 tabular-nums">{detail}</p>
        </div>
        {action}
      </div>
      {progress === null ? null : (
        <div aria-hidden="true" className="h-1 bg-on-stage/15">
          <div className="h-full bg-on-stage/80" style={{ width: `${progress * 100}%` }} />
        </div>
      )}
    </div>
  );
}

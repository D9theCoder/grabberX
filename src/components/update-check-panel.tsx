"use client";

import Link from "next/link";
import { Button, Spinner } from "@/components/ui/button";
import { checkSummary, newFilesLabel, resultsOf, staleResults } from "@/lib/update-check";
import type { UpdateCheckState } from "@/lib/update-check";

export function UpdateCheckPanel({
  state,
  busy,
  updating,
  onCancel,
  onUpdateStale,
}: {
  state: UpdateCheckState;
  busy: boolean;
  updating: boolean;
  onCancel: () => void;
  onUpdateStale: () => void;
}) {
  if (state.status === "idle") return null;
  const stale = staleResults(state);
  const unknown = resultsOf(state).filter((result) => result.state === "unknown");

  return (
    <section aria-label="Update check" className="flex flex-col gap-3 rounded-md border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" className="m-0 flex items-center gap-2 text-label">
          {state.status === "checking" ? <Spinner /> : null}
          {checkSummary(state)}
        </p>
        <div className="flex items-center gap-2">
          {state.status === "checking" ? (
            <Button size="sm" variant="ghost" onClick={onCancel}>
              Stop checking
            </Button>
          ) : null}
          {stale.length > 0 ? (
            <Button variant="primary" loading={updating} disabled={busy} onClick={onUpdateStale}>
              Update stale ({stale.length})
            </Button>
          ) : null}
        </div>
      </div>

      {stale.length > 0 ? (
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
          {stale.map((result) => (
            <li key={result.folder}>
              <Link
                href={`/library/${encodeURIComponent(result.folder)}`}
                className="flex items-baseline gap-2 rounded-sm border border-line px-2 py-1 hover:border-ink"
              >
                <span className="font-mono text-code">{result.folder}</span>
                <span className="text-small text-ink-2 tabular-nums">{newFilesLabel(result)}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}

      {unknown.length > 0 ? (
        <details className="text-small text-ink-2">
          <summary className="cursor-pointer">Not checked ({unknown.length})</summary>
          <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0">
            {unknown.map((result) => (
              <li key={result.folder}>
                <span className="font-mono">{result.folder}</span>: {result.reason}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

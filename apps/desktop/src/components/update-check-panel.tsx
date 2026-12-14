"use client";

import { Button, Spinner } from "@/components/ui/button";
import { checkSummary, resultsOf, staleResults } from "@/lib/update-check";
import type { UpdateCheckState } from "@/lib/update-check";

export function UpdateCheckPanel({
  state,
  busy,
  updating,
  onCancel,
  onUpdateStale,
  onDismiss,
}: {
  state: UpdateCheckState;
  busy: boolean;
  updating: boolean;
  onCancel: () => void;
  onUpdateStale: () => void;
  onDismiss: () => void;
}) {
  if (state.status === "idle") return null;
  const stale = staleResults(state);
  const unknown = resultsOf(state).filter((result) => result.state === "unknown");

  return (
    <section aria-label="Update check" className="motion-fade-in rounded-lg bg-sunken px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p role="status" className="m-0 flex min-h-control-sm items-center gap-2 tabular-nums">
          {state.status === "checking" ? <Spinner /> : null}
          {checkSummary(state)}
        </p>
        {/* In the summary's row while closed: a check finds these late, and a line of their own pushed the albums. */}
        {unknown.length > 0 ? (
          <details className="mr-auto text-small text-ink-2 open:order-last open:basis-full">
            <summary className="cursor-pointer">Not checked ({unknown.length})</summary>
            <ul className="m-0 mt-1.5 flex list-none flex-col gap-1 p-0">
              {unknown.map((result) => (
                <li key={result.folder}>
                  <span className="font-medium text-ink">{result.folder}</span>: {result.reason}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          {stale.length > 0 ? (
            <Button variant="primary" size="sm" loading={updating} disabled={busy} onClick={onUpdateStale}>
              Update {stale.length} {stale.length === 1 ? "account" : "accounts"}
            </Button>
          ) : null}
          {state.status === "checking" ? (
            <Button size="sm" variant="plain" onClick={onCancel}>
              Stop checking
            </Button>
          ) : (
            <Button size="sm" variant="plain" onClick={onDismiss}>
              Done
            </Button>
          )}
        </div>
      </div>

    </section>
  );
}

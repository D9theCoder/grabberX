"use client";

import { Button } from "@/components/ui/button";

export const CRASH_HEADING = "This page hit a problem";

export function CrashScreen({ reference, onRetry }: { reference?: string; onRetry: () => void }) {
  return (
    <main role="alert" className="mx-auto flex max-w-md flex-col items-start gap-4 px-4 py-16">
      <h1 className="m-0 text-display">{CRASH_HEADING}</h1>
      <p className="m-0 text-body text-ink-2">
        Your files and downloads are not affected. Try the page again; if it keeps happening, restart grabberX.
      </p>
      {reference ? <p className="m-0 font-mono text-small text-ink-2">Reference {reference}</p> : null}
      <div className="flex gap-2">
        <Button variant="primary" onClick={onRetry}>
          Try again
        </Button>
        {/* A full load, not a client navigation: whatever broke may still be in memory. */}
        <Button variant="ghost" onClick={() => window.location.assign(window.location.pathname.startsWith("/m") ? "/m" : "/library")}>
          Go to Library
        </Button>
      </div>
    </main>
  );
}

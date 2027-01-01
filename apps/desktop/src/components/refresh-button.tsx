"use client";

import { useEffect, useState, useTransition } from "react";
import { refreshLibrary } from "@/app/actions";
import { ReloadIcon } from "@/components/icons";
import { useShadcn } from "@/components/look-provider";
import { Button } from "@/components/shadcn/button";
import { cn } from "@/lib/cn";
import { REFRESH_EVENT, requestRefresh } from "@/lib/refresh";
import { notifyRunsChanged } from "@/lib/task-list";

/** Long enough to be seen when the reload itself is instant. */
const MIN_SPIN_MS = 500;

/**
 * Reads the library and history from disk again, in place: scroll position, filters and selection stay. F5 does the
 * same, so only one of these is mounted.
 */
export function RefreshButton({ className }: { className?: string }) {
  const [pending, startRefresh] = useTransition();
  const [spinning, setSpinning] = useState(false);

  useEffect(() => {
    const refresh = () => {
      setSpinning(true);
      startRefresh(async () => {
        await refreshLibrary();
        notifyRunsChanged();
      });
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "F5" || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (!event.repeat) requestRefresh();
    };
    window.addEventListener(REFRESH_EVENT, refresh);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(REFRESH_EVENT, refresh);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    if (!spinning || pending) return;
    const timer = setTimeout(() => setSpinning(false), MIN_SPIN_MS);
    return () => clearTimeout(timer);
  }, [spinning, pending]);

  const shadcn = useShadcn();
  const icon = <ReloadIcon className={cn(!shadcn && "size-4", spinning && "animate-[spin_700ms_linear_infinite]")} />;
  if (shadcn) {
    return (
      <Button variant="ghost" size="icon-sm" aria-label="Refresh" aria-keyshortcuts="F5" aria-busy={spinning || undefined} title="Refresh (F5)" onClick={requestRefresh} className={className}>
        {icon}
      </Button>
    );
  }
  return (
    <button
      type="button"
      aria-label="Refresh"
      aria-keyshortcuts="F5"
      aria-busy={spinning || undefined}
      title="Refresh (F5)"
      onClick={requestRefresh}
      className={cn(
        "flex size-7 flex-none items-center justify-center rounded-sm text-ink-2 transition-[scale,background-color] duration-press ease-out hover:bg-fill hover:text-ink active:scale-[0.97]",
        className,
      )}
    >
      {icon}
    </button>
  );
}

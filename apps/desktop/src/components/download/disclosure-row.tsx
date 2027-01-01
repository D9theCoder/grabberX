"use client";

import { useId, useState } from "react";
import type { ReactNode } from "react";
import { ChevronIcon } from "@/components/icons";
import { cn } from "@/lib/cn";

interface DisclosureRowProps {
  label: string;
  /** The state while closed, e.g. "Defaults" or "2 changed". */
  summary: string;
  children: ReactNode;
}

/** A row of a group that opens more rows beneath itself. Its content stays mounted only while open. */
export function DisclosureRow({ label, summary, children }: DisclosureRowProps) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        data-row
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-11.5 w-full items-center justify-between gap-4 rounded-lg px-3.5 py-2 text-left"
      >
        <span>{label}</span>
        <span className="flex items-center gap-1.5 text-ink-2">
          {summary}
          <ChevronIcon
            strokeWidth={2}
            className={cn("size-3 transition-transform duration-dialog ease-slide", open && "rotate-90")}
          />
        </span>
      </button>
      {open ? (
        <div id={panel} className="motion-fade-in border-t border-line">
          {children}
        </div>
      ) : null}
    </div>
  );
}

"use client";

import { Popover } from "@base-ui/react/popover";
import type { ReactNode } from "react";
import { InfoIcon } from "@/components/icons";
import { useShadcn } from "@/components/look-provider";
import { FloatingPanel, usePane } from "@/components/ui/glass";
import { cn } from "@/lib/cn";

/**
 * An ⓘ beside a name, for background that isn't needed to use a setting. Opens on hover, a click or Enter. Never for a
 * state, a warning or an answer: those have to be seen without asking.
 */
export function InfoTip({ about, children }: { about: string; children: ReactNode }) {
  const shadcn = useShadcn();
  const pane = usePane();
  return (
    <Popover.Root>
      <Popover.Trigger
        openOnHover
        delay={150}
        aria-label={`About ${about}`}
        className={cn(
          // Taller than the line it sits on without making the row any taller.
          "relative ml-1 inline-flex size-4 flex-none cursor-pointer items-center justify-center self-center rounded-full after:absolute after:-inset-1.5 after:content-['']",
          shadcn
            ? "text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-popup-open:text-foreground"
            : "text-ink-2 hover:text-ink data-popup-open:text-ink",
        )}
      >
        <InfoIcon className="size-4" />
      </Popover.Trigger>
      <Popover.Portal container={pane}>
        <Popover.Positioner side="top" align="start" alignOffset={-10} sideOffset={6} collisionPadding={12} className="z-[60] outline-none">
          <Popover.Popup
            data-info
            render={shadcn ? undefined : <FloatingPanel plain="rounded-lg bg-surface text-ink shadow-float" />}
            className={cn(
              "max-w-72 origin-(--transform-origin) outline-none",
              shadcn
                ? "rounded-lg bg-popover p-2.5 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95"
                : "motion-menu-in px-3 py-2.5 text-small",
            )}
          >
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

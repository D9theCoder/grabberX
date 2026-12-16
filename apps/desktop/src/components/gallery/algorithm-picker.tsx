"use client";

import { Menu } from "@ui-sdk/react/menu";
import type { ReactElement } from "react";
import type { SmoothChoice } from "@/app/settings/smooth-actions";
import {
  GlassMenuContent,
  GlassMenuGroup,
  GlassMenuLabel,
  GlassMenuRadioGroup,
  GlassMenuRadioItem,
  GlassMenuSeparator,
  GlassMenuTrigger,
} from "@/components/liquid-glass/glass-menu";
import { ALGORITHM_CHOICES, ALGORITHMS } from "@grabberx/shared/lib/interpolation";
import type { AlgorithmChoice } from "@grabberx/shared/lib/interpolation";
import { cn } from "@/lib/cn";

const PANEL = [
  "z-30 w-72 max-w-[calc(100vw-1.5rem)] max-h-[min(var(--available-height),28rem)] overflow-y-auto overscroll-contain",
  "!text-on-stage",
  "origin-(--transform-origin) transition-[opacity,scale] duration-150 ease-out motion-reduce:transition-none",
  "data-[starting-style]:scale-95 data-[starting-style]:opacity-0 data-[ending-style]:scale-95 data-[ending-style]:opacity-0",
].join(" ");

/** The kit's rows are one line high; these carry a second line that says what the choice does. */
const TALL_ROW = "!h-auto min-h-10 shrink-0 py-1.5 !whitespace-normal";

function Choice({ value, label, hint }: { value: string; label: string; hint: string }) {
  return (
    <GlassMenuRadioItem value={value} className={TALL_ROW}>
      <span className="flex min-w-0 flex-col">
        <span>{label}</span>
        <span className="text-small font-normal text-on-stage/60">{hint}</span>
      </span>
    </GlassMenuRadioItem>
  );
}

/**
 * Which algorithm smooths the video, in the kit's menu. It is drawn inside `container`, which is part of the player,
 * so it also shows in fullscreen.
 */
export function AlgorithmPicker({
  choice,
  open,
  onOpenChange,
  onChoose,
  container,
  panel,
  clear,
  children,
}: {
  /** The saved choice; null until it has been asked for. */
  choice: SmoothChoice | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChoose: (change: Partial<SmoothChoice>) => void;
  container: HTMLElement | null;
  /** The look's panel over a video. */
  panel: string;
  /** How far over its button it starts. */
  clear: number;
  /** The button that opens it. */
  children: ReactElement;
}) {
  const searching = choice?.algorithm === "search" || choice?.algorithm === "nvof";
  return (
    <Menu open={open} onOpenChange={onOpenChange} container={container}>
      <GlassMenuTrigger asChild>{children}</GlassMenuTrigger>
      {choice ? (
        // The viewer leaves the keys of anything in a menu to the menu.
        // Without the kit's popup mark: its stylesheet, which comes with any glass menu and stays, hides the rows of a
        // marked list until a glass surface fades them in, and this list has none.
        <GlassMenuContent side="top" align="end" sideOffset={clear} aria-label="Interpolation algorithm" className={cn(PANEL, panel)} data-glass-popup={undefined}>
          <GlassMenuGroup>
            <GlassMenuLabel>Algorithm</GlassMenuLabel>
            <GlassMenuRadioGroup value={choice.algorithm} onValueChange={(algorithm) => onChoose({ algorithm: algorithm as AlgorithmChoice })}>
              {ALGORITHM_CHOICES.filter((entry) => entry.id !== "lsfg" || choice.lsfg || choice.algorithm === "lsfg").map((entry) => (
                <Choice key={entry.id} value={entry.id} label={entry.label} hint={entry.hint} />
              ))}
            </GlassMenuRadioGroup>
          </GlassMenuGroup>
          {searching ? (
            <>
              <GlassMenuSeparator />
              <GlassMenuGroup>
                <GlassMenuLabel>Method</GlassMenuLabel>
                <GlassMenuRadioGroup value={String(choice.method)} onValueChange={(method) => onChoose({ method: Number(method) })}>
                  {ALGORITHMS.map((entry) => (
                    <Choice key={entry.value} value={String(entry.value)} label={entry.label} hint={entry.hint} />
                  ))}
                </GlassMenuRadioGroup>
              </GlassMenuGroup>
            </>
          ) : null}
        </GlassMenuContent>
      ) : null}
    </Menu>
  );
}

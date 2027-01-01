"use client";

import { Menu } from "@ui-sdk/react/menu";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import type { SmoothChoice } from "@/app/settings/smooth-actions";
import { BackIcon, ChevronIcon, RateIcon, SmoothIcon, TuneIcon } from "@/components/icons";
import {
  GlassMenuCheckboxItem,
  GlassMenuContent,
  GlassMenuGroup,
  GlassMenuItem,
  GlassMenuLabel,
  GlassMenuRadioGroup,
  GlassMenuRadioItem,
  GlassMenuTrigger,
} from "@/components/liquid-glass/glass-menu";
import { screenRate } from "@/components/screen-rate";
import { ALGORITHM_CHOICES, ALGORITHMS, INTERPOLATION_TARGETS, TARGET_LABELS } from "@grabberx/shared/lib/interpolation";
import type { AlgorithmChoice, InterpolationTarget } from "@grabberx/shared/lib/interpolation";
import { lsfgNotInDll } from "@grabberx/shared/lib/lsfg";
import type { LsfgVersion } from "@grabberx/shared/lib/lsfg";
import { cn } from "@/lib/cn";

const PANEL = [
  "z-30 w-72 max-w-[calc(100vw-1.5rem)] max-h-[min(var(--available-height),28rem)] overflow-y-auto overscroll-contain",
  "!text-on-stage",
  "origin-(--transform-origin) transition-[opacity,scale] duration-menu ease-out motion-reduce:transition-none",
  "data-[starting-style]:scale-95 data-[starting-style]:opacity-0 data-[ending-style]:scale-95 data-[ending-style]:opacity-0",
].join(" ");

/** The kit's rows are one line high; these carry a second line that says what the choice does. */
const TALL_ROW = "!h-auto min-h-10 shrink-0 py-1.5 !whitespace-normal data-[disabled]:text-on-stage/60";

const LSFG_OF: Partial<Record<AlgorithmChoice, LsfgVersion>> = { lsfg: "3.1", lsfg4: "4" };

type View = "main" | "algorithm" | "method" | "rate";

/** The words of a row: its name, and under it what it does or what is chosen now. */
function Words({ label, hint }: { label: string; hint?: string }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span>{label}</span>
      {hint ? <span className="text-small font-normal text-on-stage/60">{hint}</span> : null}
    </span>
  );
}

function Choice({ value, label, hint, disabled }: { value: string; label: string; hint?: string; disabled?: boolean }) {
  return (
    <GlassMenuRadioItem value={value} disabled={disabled} closeOnSelect={false} className={TALL_ROW}>
      <Words label={label} hint={hint} />
    </GlassMenuRadioItem>
  );
}

function Choices({ title, value, onChoose, onBack, children }: { title: string; value: string; onChoose: (value: string) => void; onBack: () => void; children: ReactNode }) {
  return (
    <>
      <GlassMenuItem value="back" closeOnSelect={false} onSelect={onBack} className="shrink-0">
        <BackIcon />
        Back
      </GlassMenuItem>
      <GlassMenuGroup>
        <GlassMenuLabel>{title}</GlassMenuLabel>
        <GlassMenuRadioGroup value={value} onValueChange={onChoose}>
          {children}
        </GlassMenuRadioGroup>
      </GlassMenuGroup>
    </>
  );
}

/** The menu's pages. They live as long as the menu is open, so it always opens on the first one. */
function Pages({ choice, smooth, onSmooth, onChoose }: { choice: SmoothChoice; smooth: boolean; onSmooth: (on: boolean) => void; onChoose: (change: Partial<SmoothChoice>) => void }) {
  const [view, setView] = useState<View>("main");
  const [rate, setRate] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const shown = useRef<View>("main");

  useEffect(() => {
    let gone = false;
    void screenRate().then((next) => {
      if (!gone) setRate(next);
    });
    return () => {
      gone = true;
    };
  }, []);

  // The row that was pressed is gone with its page, and focus with it: without this the next key would be the viewer's.
  useLayoutEffect(() => {
    if (shown.current === view) return;
    const row = view === "main" ? `[data-opens="${shown.current}"]` : "[role=menuitemradio][aria-checked=true]";
    shown.current = view;
    const target = root.current?.querySelector<HTMLElement>(row) ?? root.current?.querySelector<HTMLElement>("[role^=menuitem]");
    target?.focus();
  }, [view]);

  const back = () => setView("main");
  const searching = choice.algorithm === "search" || choice.algorithm === "nvof";
  const opener = (to: View, label: string, hint: string | undefined, icon: ReactNode) => (
    <GlassMenuItem value={to} data-opens={to} aria-haspopup="menu" closeOnSelect={false} onSelect={() => setView(to)} className={TALL_ROW}>
      {icon}
      <Words label={label} hint={hint} />
      <ChevronIcon className="ml-auto opacity-50" />
    </GlassMenuItem>
  );

  return (
    <div ref={root} className="flex flex-col">
      {view === "algorithm" ? (
        <Choices title="Algorithm" value={choice.algorithm} onChoose={(algorithm) => onChoose({ algorithm: algorithm as AlgorithmChoice })} onBack={back}>
          {ALGORITHM_CHOICES.filter((entry) => choice.algorithm === entry.id || (entry.id in LSFG_OF ? choice.lsfg.length > 0 : entry.id !== "rife4" || choice.rife)).map((entry) => {
            // Shown with the reason where only the other version works, so it isn't looked for in vain.
            const version = LSFG_OF[entry.id];
            const missing = version !== undefined && choice.lsfg.length > 0 && !choice.lsfg.includes(version);
            return <Choice key={entry.id} value={entry.id} label={entry.label} hint={missing ? lsfgNotInDll(version) : entry.hint} disabled={missing} />;
          })}
        </Choices>
      ) : view === "method" ? (
        <Choices title="Method" value={String(choice.method)} onChoose={(method) => onChoose({ method: Number(method) })} onBack={back}>
          {ALGORITHMS.map((entry) => (
            <Choice key={entry.value} value={String(entry.value)} label={entry.label} hint={entry.hint} />
          ))}
        </Choices>
      ) : view === "rate" ? (
        <Choices title="Frame rate" value={choice.target} onChoose={(target) => onChoose({ target: target as InterpolationTarget })} onBack={back}>
          {INTERPOLATION_TARGETS.map((target) => (
            <Choice
              key={target}
              value={target}
              label={TARGET_LABELS[target]}
              hint={target === "screen" ? `Matches the screen the window is on${rate === null ? "." : `: ${Math.round(rate)} Hz.`}` : undefined}
            />
          ))}
        </Choices>
      ) : (
        <>
          <GlassMenuCheckboxItem value="smooth" checked={smooth} onCheckedChange={onSmooth} className="shrink-0">
            <SmoothIcon />
            Smooth motion
          </GlassMenuCheckboxItem>
          {opener("algorithm", "Algorithm", ALGORITHM_CHOICES.find((entry) => entry.id === choice.algorithm)?.label, <TuneIcon />)}
          {searching ? opener("method", "Method", ALGORITHMS.find((entry) => entry.value === choice.method)?.label, <TuneIcon />) : null}
          {opener("rate", "Frame rate", TARGET_LABELS[choice.target], <RateIcon />)}
        </>
      )}
    </div>
  );
}

/**
 * How the video is smoothed, in the kit's menu: the phone's menu, a page for each choice. It is drawn inside `container`,
 * which is part of the player, so it also shows in fullscreen.
 */
export function MotionMenu({
  choice,
  smooth,
  onSmooth,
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
  smooth: boolean;
  onSmooth: (on: boolean) => void;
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
  return (
    <Menu open={open} onOpenChange={onOpenChange} container={container}>
      <GlassMenuTrigger asChild>{children}</GlassMenuTrigger>
      {choice ? (
        // The viewer leaves the keys of anything in a menu to the menu.
        // Without the kit's popup mark: its stylesheet, which comes with any glass menu and stays, hides the rows of a
        // marked list until a glass surface fades them in, and this list has none.
        <GlassMenuContent side="top" align="end" sideOffset={clear} aria-label="Motion settings" className={cn(PANEL, panel)} data-glass-popup={undefined}>
          <Pages choice={choice} smooth={smooth} onSmooth={onSmooth} onChoose={onChoose} />
        </GlassMenuContent>
      ) : null}
    </Menu>
  );
}

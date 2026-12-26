"use client";

import Link from "next/link";
import { createContext, useContext } from "react";
import type { ComponentProps, ReactNode } from "react";
import { UpDownIcon } from "@/components/icons";
import { CLEAR_TINT } from "@/components/glass-tuning";
import { RangeSlider } from "@/components/liquid-glass/controls/RangeSlider";
import { Switch as KitSwitch } from "@/components/liquid-glass/controls/Switch";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassButtonGroup, GlassButtonGroupItem } from "@/components/liquid-glass/glass-button-group";
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- `PaneDialog` below is where it is wrapped.
import { GlassDialog, GlassDialogContent, GlassDialogDescription, GlassDialogTitle } from "@/components/liquid-glass/glass-dialog";
import { GlassMenu, GlassMenuContent, GlassMenuRadioGroup, GlassMenuRadioItem, GlassMenuTrigger } from "@/components/liquid-glass/glass-menu";
import { GlassTabs } from "@/components/liquid-glass/glass-tabs";
import type { AlertProps } from "@/components/ui/alert";
import { useHybrid } from "@/components/look-provider";
import { Spinner } from "@/components/ui/button";
import type { ButtonProps } from "@/components/ui/button";
import type { SegmentedOption } from "@/components/ui/segmented";
import type { SelectProps } from "@/components/ui/select";
import { useKitValue } from "@/components/ui/use-kit-value";
import { cn } from "@/lib/cn";

/*
 * The app's controls drawn with the Liquid Glass kit (docs/DESIGN.md §2.1). Each takes what its Classic twin takes.
 * The kit's files are never edited; what differs from its defaults is passed in here.
 */

/** A bar floats over content and its controls are 40px of clear glass. A pane is a dialog, whose buttons keep their words. */
type Place = "page" | "bar" | "pane";

const PlaceContext = createContext<Place>("page");

export function GlassBar({ children }: { children: ReactNode }) {
  return <PlaceContext.Provider value="bar">{children}</PlaceContext.Provider>;
}

/** On a flat page clear Liquid glass reads as a grey smudge, so it takes a colour there. Hybrid is the kit's own everywhere. */
const SOFT = "bg-white text-ink dark:bg-[#48484c]";

function useQuiet(bar: boolean): { material: "clear" | "tinted"; className?: string } {
  const hybrid = useHybrid();
  return bar || hybrid ? { material: "clear" } : { material: "tinted", className: SOFT };
}

export function GlassKitButton({ variant = "secondary", size = "md", loading = false, icon, children, className, disabled, ...rest }: ButtonProps) {
  const place = useContext(PlaceContext);
  const pane = place === "pane";
  const bar = place === "bar";
  const quiet = useQuiet(bar);
  const height = size === "lg" ? "lg" : bar ? "md" : "sm";
  const word = !pane && icon && typeof children === "string" ? children : undefined;
  const primary = variant === "primary";
  return (
    <GlassButton
      // UI SDK types its click handler for any element; ours are written for a button, which this is.
      {...(rest as Partial<ComponentProps<typeof GlassButton>>)}
      size={height}
      material={primary ? "tinted" : quiet.material}
      tint={CLEAR_TINT}
      icon={(word || pane) && !loading ? icon : undefined}
      aria-label={word ?? rest["aria-label"]}
      title={rest.title ?? word}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      className={cn(primary ? "bg-primary text-on-primary" : quiet.className, word && (height === "md" ? "w-10 !px-0" : "w-8 !px-0"), className)}
    >
      {loading ? (
        <span className="relative inline-flex items-center">
          {/* Transparent, not hidden: it still names the button and still sizes it. */}
          <span className="inline-flex items-center gap-1.5 opacity-0">{word ? icon : children}</span>
          <Spinner className="absolute inset-0 m-auto" />
        </span>
      ) : word ? undefined : (
        children
      )}
    </GlassButton>
  );
}

export function GlassKitLink({ href, children }: { href: string; children: string }) {
  const bar = useContext(PlaceContext) === "bar";
  return (
    <GlassButton asChild size={bar ? "md" : "sm"} tint={CLEAR_TINT} {...useQuiet(bar)}>
      <Link href={href}>{children}</Link>
    </GlassButton>
  );
}

export function GlassSegmented({ label, options, value, onChange, className }: { label: string; options: SegmentedOption[]; value: string; onChange: (value: string) => void; className?: string }) {
  const bar = useContext(PlaceContext) === "bar";
  return (
    <GlassTabs
      aria-label={label}
      value={value}
      onValueChange={onChange}
      size={bar ? "md" : "sm"}
      className={cn("max-w-full flex-none", !className?.includes("w-full") && "w-fit", className)}
      options={options.map((option) => ({
        value: option.value,
        icon: option.icon ? <span title={option.label}>{option.icon}</span> : undefined,
        "aria-label": option.icon ? option.label : undefined,
        label: option.icon ? undefined : (
          <span title={option.title}>
            {option.label}
            {option.tag ? <span className="ml-1.5 text-xs font-normal">{option.tag}</span> : null}
          </span>
        ),
      }))}
    />
  );
}

/** One choice among a few: a capsule that grows into its menu. */
export function GlassPicker<Value extends string>({ label, value, options, onChange, disabled, className }: SelectProps<Value>) {
  const bar = useContext(PlaceContext) === "bar";
  const quiet = useQuiet(bar);
  return (
    <GlassMenu>
      <GlassButtonGroup aria-label={label} size={bar ? "md" : "sm"} material={quiet.material} tint={CLEAR_TINT} disabled={disabled} className={cn("max-w-full", quiet.className, className)}>
        <GlassMenuTrigger asChild>
          <GlassButtonGroupItem aria-label={label} className="min-w-0">
            <span className="inline-flex min-w-0 items-center gap-2">
              <span className="truncate">{options.find((option) => option.value === value)?.label}</span>
              <UpDownIcon className="opacity-60" />
            </span>
          </GlassButtonGroupItem>
        </GlassMenuTrigger>
      </GlassButtonGroup>
      <GlassMenuContent align="end" className="max-h-[min(var(--available-height),360px)]">
        <GlassMenuRadioGroup value={value} onValueChange={(next: unknown) => onChange(next as Value)}>
          {options.map((option) => (
            <GlassMenuRadioItem key={option.value} value={option.value} disabled={option.disabled} closeOnSelect>
              {option.label}
            </GlassMenuRadioItem>
          ))}
        </GlassMenuRadioGroup>
      </GlassMenuContent>
    </GlassMenu>
  );
}

export function GlassSwitch({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  const kit = useKitValue(checked, onChange, disabled);
  return (
    <label data-switch className="inline-flex flex-none">
      <span className="sr-only">{label}</span>
      <KitSwitch key={kit.drawing} label="" checked={checked} disabled={disabled} onChange={kit.change} />
    </label>
  );
}

/**
 * A dialog of the kit, with its edge, buttons and motion, on solid ground: it holds text to read, so nothing of the page
 * shows through, whatever Settings → Glass says. It hangs from the body: in the
 * viewer it would take the viewer's light words. The pane never scrolls, or its glass would go with it: what is in it does,
 * clipped so that the shadows round its glass buttons don't count as something to scroll to;
 * or with `listScrolls` only the list in it, which then gives way in a low window.
 */
export function PaneDialog({ open, onClose, width = "form", listScrolls = false, children }: { open: boolean; onClose: () => void; width?: "alert" | "form" | "wide"; listScrolls?: boolean; children: ReactNode }) {
  return (
    <GlassDialog
      alert={width === "alert"}
      container={typeof document === "undefined" ? undefined : document.body}
      open={open}
      onOpenChange={(next: boolean) => {
        if (!next) onClose();
      }}
    >
      <GlassDialogContent tint={1} className={cn("z-[56] text-ink", width === "wide" && "w-[min(32rem,calc(100%-2rem))]!")}>
        <span data-pane-ground aria-hidden className="pointer-events-none absolute inset-px -z-1 rounded-[inherit] bg-surface" />
        <div data-pane-scroll className={cn("relative -mx-[22px] flex min-h-0 flex-col gap-4 px-[22px]", listScrolls ? "-my-1.5 py-1.5" : "-my-3.5", listScrolls ? "" : "overflow-x-hidden overflow-y-auto")}>
          {listScrolls ? children : <div className="-mx-[22px] flex flex-none flex-col gap-4 overflow-clip px-[22px] py-3.5">{children}</div>}
        </div>
      </GlassDialogContent>
    </GlassDialog>
  );
}

export function GlassAlert({ open, onCancel, title, children, confirmLabel, onConfirm, busy = false }: AlertProps) {
  return (
    <PaneDialog width="alert" open={open} onClose={() => !busy && onCancel()}>
      <GlassDialogTitle className="break-words">{title}</GlassDialogTitle>
      {children ? <GlassDialogDescription className="break-words">{children}</GlassDialogDescription> : null}
      <GlassPane>
        <div className="flex justify-end gap-2">
          <GlassKitButton disabled={busy} onClick={onCancel}>
            Cancel
          </GlassKitButton>
          <GlassKitButton variant="primary" loading={busy} onClick={onConfirm}>
            {confirmLabel}
          </GlassKitButton>
        </div>
      </GlassPane>
    </PaneDialog>
  );
}

export function GlassSheet({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  return (
    <PaneDialog open={open} onClose={onClose}>
      <GlassDialogTitle>{title}</GlassDialogTitle>
      <PlaceContext.Provider value="pane">
        {children}
        <div className="flex justify-end">
          <GlassKitButton variant="primary" onClick={onClose}>
            Done
          </GlassKitButton>
        </div>
      </PlaceContext.Provider>
    </PaneDialog>
  );
}

export function GlassSlider({ label, value, min = 0, max, step = 1, onChange, className }: { label: string; value: number; min?: number; max: number; step?: number; onChange: (value: number) => void; className?: string }) {
  return (
    // The kit shows a slider's name above it and stops at 28rem; here the name is for screen readers only.
    <div className={cn("[&>div]:max-w-none [&>div]:gap-0 [&>div>div:first-child]:sr-only", className)}>
      <RangeSlider label={label} showValue={false} size="sm" min={min} max={max} step={step} value={value} onChange={onChange} />
    </div>
  );
}

/** Content of a dialog the caller builds itself. */
export function GlassPane({ children }: { children: ReactNode }) {
  return <PlaceContext.Provider value="pane">{children}</PlaceContext.Provider>;
}

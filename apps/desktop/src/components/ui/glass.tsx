"use client";

import Link from "next/link";
import { createContext, useContext } from "react";
import type { ComponentProps, ReactNode } from "react";
import { UpDownIcon } from "@/components/icons";
import { RangeSlider } from "@/components/liquid-glass/controls/RangeSlider";
import { Switch as KitSwitch } from "@/components/liquid-glass/controls/Switch";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassButtonGroup, GlassButtonGroupItem } from "@/components/liquid-glass/glass-button-group";
import { GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogDescription, GlassDialogFooter, GlassDialogTitle } from "@/components/liquid-glass/glass-dialog";
import { GlassMenu, GlassMenuContent, GlassMenuRadioGroup, GlassMenuRadioItem, GlassMenuTrigger } from "@/components/liquid-glass/glass-menu";
import { GlassTabs } from "@/components/liquid-glass/glass-tabs";
import type { AlertProps } from "@/components/ui/alert";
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

/** A bar floats over content and its controls are 40px of clear glass. A pane is glass already, so buttons in it aren't. */
type Place = "page" | "bar" | "pane";

const PlaceContext = createContext<Place>("page");

export function GlassBar({ children }: { children: ReactNode }) {
  return <PlaceContext.Provider value="bar">{children}</PlaceContext.Provider>;
}

/** On a flat page clear glass reads as a grey smudge, so it takes a colour there. */
const SOFT = "bg-white text-ink dark:bg-[#48484c]";

export function GlassKitButton({ variant = "secondary", size = "md", loading = false, icon, children, className, disabled, classic, ...rest }: ButtonProps & { classic: ReactNode }) {
  const place = useContext(PlaceContext);
  if (place === "pane") return classic;
  const bar = place === "bar";
  const height = size === "lg" ? "lg" : bar ? "md" : "sm";
  const word = icon && typeof children === "string" ? children : undefined;
  const primary = variant === "primary";
  return (
    <GlassButton
      // UI SDK types its click handler for any element; ours are written for a button, which this is.
      {...(rest as Partial<ComponentProps<typeof GlassButton>>)}
      size={height}
      material={primary || !bar ? "tinted" : "clear"}
      icon={word && !loading ? icon : undefined}
      aria-label={word ?? rest["aria-label"]}
      title={rest.title ?? word}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      className={cn(primary ? "bg-primary text-on-primary" : !bar && SOFT, word && (height === "md" ? "w-10 !px-0" : "w-8 !px-0"), className)}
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

export function GlassKitLink({ href, children, classic }: { href: string; children: string; classic: ReactNode }) {
  const place = useContext(PlaceContext);
  if (place === "pane") return classic;
  const bar = place === "bar";
  return (
    <GlassButton asChild size={bar ? "md" : "sm"} material={bar ? "clear" : "tinted"} className={bar ? undefined : SOFT}>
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
        icon: option.icon,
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
  return (
    <GlassMenu>
      <GlassButtonGroup aria-label={label} size={bar ? "md" : "sm"} material={bar ? "clear" : "tinted"} disabled={disabled} className={cn("max-w-full", !bar && SOFT, className)}>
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

export function GlassAlert({ open, onCancel, title, children, confirmLabel, onConfirm, busy = false }: AlertProps) {
  return (
    <GlassDialog
      alert
      open={open}
      onOpenChange={(next: boolean) => {
        if (!next && !busy) onCancel();
      }}
    >
      <GlassDialogContent>
        <GlassDialogTitle className="break-words">{title}</GlassDialogTitle>
        {children ? <GlassDialogDescription className="break-words">{children}</GlassDialogDescription> : null}
        <GlassDialogFooter>
          <GlassDialogClose disabled={busy}>Cancel</GlassDialogClose>
          {/* A submit button with no form: it keeps the dialog open while the work runs; the caller closes it. */}
          <GlassDialogClose variant="solid" type="submit" disabled={busy} aria-busy={busy || undefined} onClick={onConfirm}>
            {busy ? <Spinner /> : null}
            {confirmLabel}
          </GlassDialogClose>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  );
}

export function GlassSheet({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  return (
    <GlassDialog
      open={open}
      onOpenChange={(next: boolean) => {
        if (!next) onClose();
      }}
    >
      <GlassDialogContent>
        <GlassDialogTitle>{title}</GlassDialogTitle>
        <PlaceContext.Provider value="pane">
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto">{children}</div>
        </PlaceContext.Provider>
        <GlassDialogFooter>
          <GlassDialogClose variant="solid">Done</GlassDialogClose>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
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

/** Content of a dialog the caller builds itself, so the buttons in it aren't glass on glass. */
export function GlassPane({ children }: { children: ReactNode }) {
  return <PlaceContext.Provider value="pane">{children}</PlaceContext.Provider>;
}

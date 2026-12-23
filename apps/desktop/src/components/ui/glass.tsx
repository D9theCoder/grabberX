"use client";

import Link from "next/link";
import { AlertDialogBackdrop, AlertDialogContent } from "@ui-sdk/react/alert-dialog";
import { DialogBackdrop, DialogContent } from "@ui-sdk/react/dialog";
import { createContext, useContext } from "react";
import type { ComponentProps, ReactNode } from "react";
import { UpDownIcon } from "@/components/icons";
import { RangeSlider } from "@/components/liquid-glass/controls/RangeSlider";
import { Switch as KitSwitch } from "@/components/liquid-glass/controls/Switch";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassButtonGroup, GlassButtonGroupItem } from "@/components/liquid-glass/glass-button-group";
import { GlassDialog, GlassDialogClose, GlassDialogDescription, GlassDialogFooter, GlassDialogTitle } from "@/components/liquid-glass/glass-dialog";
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

/** A bar floats over content and its controls are 40px of clear glass. A pane is a dialog, whose buttons are plain. */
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

/** The kit's own way in and out (`MOTION` in its glass-dialog.tsx). */
const DIALOG_MOTION =
  "[transition:opacity_.2s_ease-out,scale_.6s_linear(0,0.094,0.303,0.54,0.752,0.914,1.02,1.076,1.094,1.089,1.07,1.048,1.027,1.011,1,0.993,0.991,0.991,0.993,0.995,1)] data-[starting-style]:scale-[0.92] data-[starting-style]:opacity-0 data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 data-[ending-style]:[transition:opacity_.15s_cubic-bezier(0.23,1,0.32,1),scale_.15s_cubic-bezier(0.23,1,0.32,1)] motion-reduce:scale-100!";
const DIALOG_WIDTH = { alert: "w-[min(20rem,calc(100%-2rem))]", form: "w-[min(28rem,calc(100%-2rem))]", wide: "w-[min(32rem,calc(100%-2rem))]" };

/**
 * A dialog of the kit, in its shape and with its motion, on the plain surface of the right-click menu, where the kit's
 * GlassDialogContent is see-through glass. It hangs from the body, as that menu does: in the viewer it would take the
 * viewer's light words onto a white panel. It isn't left out of what glass pictures, so a picker's menu that opens over
 * it shows this surface and not the page beneath.
 */
export function PlainDialog({ open, onClose, width = "form", children }: { open: boolean; onClose: () => void; width?: keyof typeof DIALOG_WIDTH; children: ReactNode }) {
  const alert = width === "alert";
  const [Backdrop, Content] = alert ? [AlertDialogBackdrop, AlertDialogContent] : [DialogBackdrop, DialogContent];
  return (
    <GlassDialog
      alert={alert}
      container={typeof document === "undefined" ? undefined : document.body}
      open={open}
      onOpenChange={(next: boolean) => {
        if (!next) onClose();
      }}
    >
      <Backdrop
        data-glass-skip=""
        className="fixed inset-0 m-0 size-auto border-0 bg-black/30 p-0 transition-opacity duration-200 ease-out data-[ending-style]:opacity-0 data-[ending-style]:duration-150 data-[starting-style]:opacity-0"
      />
      <Content
        className={cn(
          "fixed inset-0 z-[56] m-auto flex h-fit max-h-[calc(100dvh-2rem)] flex-col gap-4 overflow-y-auto rounded-[38px] border-0 bg-surface px-[22px] pt-[23px] pb-3.5 text-[15px] text-ink shadow-float outline-none",
          DIALOG_WIDTH[width],
          DIALOG_MOTION,
        )}
      >
        {children}
      </Content>
    </GlassDialog>
  );
}

export function GlassAlert({ open, onCancel, title, children, confirmLabel, onConfirm, busy = false }: AlertProps) {
  return (
    <PlainDialog width="alert" open={open} onClose={() => !busy && onCancel()}>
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
    </PlainDialog>
  );
}

export function GlassSheet({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  return (
    <PlainDialog open={open} onClose={onClose}>
      <GlassDialogTitle>{title}</GlassDialogTitle>
      <PlaceContext.Provider value="pane">
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto">{children}</div>
      </PlaceContext.Provider>
      <GlassDialogFooter>
        <GlassDialogClose variant="solid">Done</GlassDialogClose>
      </GlassDialogFooter>
    </PlainDialog>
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

/** Content of a dialog the caller builds itself, so its buttons are plain too. */
export function GlassPane({ children }: { children: ReactNode }) {
  return <PlaceContext.Provider value="pane">{children}</PlaceContext.Provider>;
}

"use client";

import Link from "next/link";
import { createContext, useContext } from "react";
import type { ComponentProps, ReactNode } from "react";
import { CrossIcon, UpDownIcon } from "@/components/icons";
import { CLEAR_TINT } from "@/components/glass-tuning";
import { RangeSlider } from "@/components/liquid-glass/controls/RangeSlider";
import { Switch as KitSwitch } from "@/components/liquid-glass/controls/Switch";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassButtonGroup, GlassButtonGroupItem } from "@/components/liquid-glass/glass-button-group";
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- `PaneDialog` below is where it is wrapped.
import { GlassDialog, GlassDialogContent, GlassDialogDescription, GlassDialogTitle } from "@/components/liquid-glass/glass-dialog";
import { GlassMenu, GlassMenuContent, GlassMenuRadioGroup, GlassMenuRadioItem, GlassMenuTrigger } from "@/components/liquid-glass/glass-menu";
import { GlassPopupAnchor, GlassPopupContext } from "@/components/liquid-glass/glass-popup";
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

/**
 * Where a control lies says what it is made of. A bar floats over content, or lies over a picture: its controls are 40px
 * of clear glass. On a page and in a pane (a dialog, whose buttons keep their words) they are painted capsules.
 */
type Place = "page" | "bar" | "pane";

const PlaceContext = createContext<Place>("page");

export function GlassBar({ children }: { children: ReactNode }) {
  return <PlaceContext.Provider value="bar">{children}</PlaceContext.Provider>;
}

export const useInBar = () => useContext(PlaceContext) === "bar";

/** The kit's shape and sizes for a button, without its glass. */
const CAPSULE = "inline-flex flex-none items-center justify-center rounded-full border text-[13px] font-semibold whitespace-nowrap select-none [&_svg]:size-3.5 [&_svg]:flex-none";
const PRESSES = "transition-[scale,background-color,filter,opacity] duration-140 ease-out active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100";
const QUIET = "border-line bg-fill text-ink";
const FILLED = "border-transparent bg-primary text-on-primary enabled:hover:brightness-108";
const REMOVES = "border-transparent bg-danger text-on-primary enabled:hover:brightness-108";

function PaintedButton({ variant, size, loading = false, icon, children, className, disabled, type = "button", ...rest }: ButtonProps) {
  const alone = useContext(PlaceContext) === "page" && icon && typeof children === "string" ? children : undefined;
  const content = alone ? (
    icon
  ) : (
    <>
      {children}
      {icon}
    </>
  );
  return (
    <button
      {...rest}
      type={type}
      aria-label={alone ?? rest["aria-label"]}
      title={rest.title ?? alone}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      className={cn(
        CAPSULE,
        PRESSES,
        "gap-1.5",
        size === "lg" ? "h-12 px-6 text-[15px]" : alone ? "size-8" : "h-8 px-4",
        variant === "primary" ? FILLED : variant === "danger" ? REMOVES : cn(QUIET, "enabled:hover:bg-fill-2"),
        loading && "relative",
        className,
      )}
    >
      {loading ? (
        <>
          {/* Transparent, not hidden: it still names the button and still sizes it. */}
          <span className="inline-flex items-center gap-1.5 opacity-0">{content}</span>
          <Spinner className="absolute inset-0 m-auto" />
        </>
      ) : (
        content
      )}
    </button>
  );
}

export function GlassKitButton(props: ButtonProps) {
  return useInBar() ? <BarButton {...props} /> : <PaintedButton {...props} />;
}

function BarButton({ variant = "secondary", size = "md", loading = false, icon, children, className, disabled, ...rest }: ButtonProps) {
  const word = icon && typeof children === "string" ? children : undefined;
  const primary = variant === "primary";
  const height = size === "lg" ? "lg" : "md";
  return (
    <GlassButton
      // UI SDK types its click handler for any element; ours are written for a button, which this is.
      {...(rest as Partial<ComponentProps<typeof GlassButton>>)}
      size={height}
      material={primary ? "tinted" : "clear"}
      tint={CLEAR_TINT}
      icon={word && !loading ? icon : undefined}
      aria-label={word ?? rest["aria-label"]}
      title={rest.title ?? word}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      className={cn(primary && "bg-primary text-on-primary", word && "w-10 !px-0", className)}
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
  if (!useInBar()) {
    return (
      <Link href={href} className={cn(CAPSULE, PRESSES, QUIET, "h-8 px-4 hover:bg-fill-2")}>
        {children}
      </Link>
    );
  }
  return (
    <GlassButton asChild tint={CLEAR_TINT}>
      <Link href={href}>{children}</Link>
    </GlassButton>
  );
}

/** The way back: a chevron alone in a circle. */
export function GlassBackLink({ href, label, className, children }: { href: string; label: string; className?: string; children: ReactNode }) {
  const link = (
    <Link href={href} aria-label={label} title={label}>
      {children}
    </Link>
  );
  if (useInBar()) {
    return (
      <GlassButton asChild tint={CLEAR_TINT} className={cn("w-10 !px-0", className)}>
        {link}
      </GlassButton>
    );
  }
  return (
    <Link href={href} aria-label={label} title={label} className={cn(CAPSULE, PRESSES, QUIET, "size-10 hover:bg-fill-2 [&_svg]:size-4", className)}>
      {children}
    </Link>
  );
}

/** Empties a field as typing would, so its own handler hears of it. */
function clearField(input: HTMLInputElement | null | undefined) {
  if (!input) return;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
}

export interface PaintedFieldProps extends Omit<ComponentProps<"input">, "size"> {
  start?: ReactNode;
  clearable?: boolean;
  clearLabel?: string;
  inputClassName?: string;
}

/** A field on a page or in a dialog. The kit's field is glass, so this one has only its shape. */
export function PaintedField({ start, clearable = false, clearLabel = "Clear", className, inputClassName, placeholder, ...rest }: PaintedFieldProps) {
  return (
    <span
      className={cn(
        "inline-flex h-8 cursor-text items-center gap-2 rounded-full border border-line-strong bg-surface px-3 text-[13px] text-ink transition-[border-color,box-shadow] duration-120 [&_svg]:size-3.5",
        "focus-within:border-link focus-within:shadow-[0_0_0_3px_var(--color-focus)] has-[[aria-invalid=true]]:border-danger has-[input:disabled]:cursor-not-allowed has-[input:disabled]:opacity-40",
        clearable && "pr-1",
        className,
      )}
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        event.currentTarget.querySelector("input")?.focus();
      }}
    >
      {start ? <span className="flex flex-none items-center whitespace-nowrap text-ink-2 select-none">{start}</span> : null}
      <input
        {...rest}
        // The clear button asks whether the placeholder shows, which it can't without one.
        placeholder={placeholder ?? " "}
        className={cn("peer h-full min-w-0 flex-1 bg-transparent font-medium outline-none placeholder:font-normal placeholder:text-ink-2 disabled:cursor-not-allowed [&::-webkit-search-cancel-button]:hidden", inputClassName)}
      />
      {clearable ? (
        <button
          type="button"
          aria-label={clearLabel}
          onClick={(event) => clearField(event.currentTarget.parentElement?.querySelector("input"))}
          className="grid size-6 flex-none place-items-center rounded-full text-ink-2 peer-placeholder-shown:invisible peer-read-only:invisible hover:bg-fill hover:text-ink"
        >
          <CrossIcon />
        </button>
      ) : null}
    </span>
  );
}

export function GlassSegmented({ label, options, value, onChange, className }: { label: string; options: SegmentedOption[]; value: string; onChange: (value: string) => void; className?: string }) {
  const bar = useInBar();
  return (
    <GlassTabs
      aria-label={label}
      value={value}
      onValueChange={onChange}
      size={bar ? "md" : "sm"}
      // Hybrid's track is glass. Liquid's is a flat fill, and its lens, drawn only while held, is the same one.
      surface={bar ? undefined : "liquid"}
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

/**
 * What a picker on a page is while its menu is shut. The menu is glass and grows out of this capsule, so the kit's glass lies
 * ready behind it, unseen until the menu leaves: from then on the kit fades the paint out (`data-glass-morphing`), and back in.
 */
function PaintedTrigger({ children, className, ...rest }: ComponentProps<"button">) {
  const popup = useContext(GlassPopupContext);
  return (
    <button
      {...rest}
      type="button"
      // The kit swells and pulls the button its menu grows from, as if it were glass.
      className={cn("relative isolate inline-flex h-8 max-w-full flex-none items-center rounded-full px-3 text-[13px] font-semibold whitespace-nowrap text-ink select-none scale-100! translate-none! disabled:cursor-not-allowed disabled:opacity-40 [&_svg]:size-3.5 [&_svg]:flex-none", "[&:not([data-glass-morphing])>canvas]:invisible", className)}
    >
      {popup ? <GlassPopupAnchor popup={popup} /> : null}
      <span aria-hidden="true" className="absolute inset-0 -z-1 rounded-full border border-line bg-fill transition-colors duration-140 in-[button:enabled:hover]:bg-fill-2" />
      {children}
    </button>
  );
}

/** One choice among a few: a capsule that grows into its menu. */
export function GlassPicker<Value extends string>({ label, value, options, onChange, disabled, className }: SelectProps<Value>) {
  const bar = useInBar();
  const chosen = (
    <span className="inline-flex min-w-0 items-center gap-2">
      <span className="truncate">{options.find((option) => option.value === value)?.label}</span>
      <UpDownIcon className="opacity-60" />
    </span>
  );
  return (
    <GlassMenu>
      {bar ? (
        <GlassButtonGroup aria-label={label} material="clear" tint={CLEAR_TINT} disabled={disabled} className={cn("max-w-full", className)}>
          <GlassMenuTrigger asChild>
            <GlassButtonGroupItem aria-label={label} className="min-w-0">
              {chosen}
            </GlassButtonGroupItem>
          </GlassMenuTrigger>
        </GlassButtonGroup>
      ) : (
        <GlassMenuTrigger asChild>
          <PaintedTrigger aria-label={label} disabled={disabled} className={className}>
            {chosen}
          </PaintedTrigger>
        </GlassMenuTrigger>
      )}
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
 * clipped so that the focus rings round its buttons don't count as something to scroll to;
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
          <GlassKitButton variant="danger" loading={busy} onClick={onConfirm}>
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

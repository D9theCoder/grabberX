"use client";

import Link from "next/link";
import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { CrossIcon } from "@/components/icons";
import { useClearTint, useGlass } from "@/components/look-provider";
import { RangeSlider } from "@/components/liquid-glass/controls/RangeSlider";
import { Switch as KitSwitch } from "@/components/liquid-glass/controls/Switch";
import { GlassButtonGroup, GlassButtonGroupItem } from "@/components/liquid-glass/glass-button-group";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassCard } from "@/components/liquid-glass/glass-card";
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- `PaneDialog` below is where it is wrapped.
import { GlassDialog, GlassDialogContent, GlassDialogDescription, GlassDialogTitle } from "@/components/liquid-glass/glass-dialog";
import { GlassLayer } from "@/components/liquid-glass/glass-layer";
import { GlassSelect } from "@/components/liquid-glass/glass-select";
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

const PaneContext = createContext<HTMLElement | null>(null);

/**
 * Where a list or a tip has to be put to be seen. The kit shows a dialog in the browser's top layer, above everything else
 * whatever its z-index, so what opens in one goes inside it. Undefined outside a dialog: the page's body.
 */
export const usePane = () => useContext(PaneContext) ?? undefined;

/** The kit's shape and sizes for a button, without its glass. */
export const CAPSULE = "inline-flex flex-none items-center justify-center rounded-full border text-[13px] font-semibold whitespace-nowrap select-none [&_svg]:size-3.5 [&_svg]:flex-none";
export const PRESSES = "transition-[scale,background-color,filter,opacity] duration-press ease-out active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100";
/** Its fill is its edge. A line comes only where Windows asks for more contrast (glass.css). */
export const QUIET = "border-transparent bg-button text-ink contrast-more:border-line";
const FILLED = "border-transparent bg-primary text-on-primary enabled:hover:brightness-108";
const REMOVES = "border-transparent bg-danger text-on-primary enabled:hover:brightness-108";

/** The kit's motion on a painted control, which keeps its own flat colour (`flatten` in glass-tuning.tsx). */
const FLAT = { light: 0, shadow: 0 };
const FlatMotion = () => <GlassLayer material="tinted" optics={FLAT} pull={false} />;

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
      data-glass-host=""
      data-flat=""
      className={cn(
        CAPSULE,
        "gap-1.5 disabled:cursor-not-allowed disabled:opacity-40",
        size === "lg" ? "h-12 px-6 text-[15px]" : alone ? "size-8" : "h-8 px-4",
        variant === "primary" ? FILLED : variant === "danger" ? REMOVES : cn(QUIET, "enabled:hover:bg-button-2"),
        "relative",
        className,
      )}
    >
      <FlatMotion />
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
  const bar = useInBar();
  const grouped = useContext(GroupContext);
  if (!bar) return <PaintedButton {...props} />;
  return grouped ? <GroupedButton {...props} /> : <BarButton {...props} />;
}

/** One that removes something is red words on a page, and red words on glass in a bar. */
export function GlassKitDanger({ plain, ...props }: ButtonProps & { plain: ReactNode }) {
  return useInBar() ? <BarButton {...props} /> : plain;
}

const GroupContext = createContext(false);

/** Buttons of a bar that belong together: in Liquid Glass they share one piece of it. */
export function BarGroup({ label, children }: { label: string; children: ReactNode }) {
  const tint = useClearTint();
  if (!useGlass()) return children;
  return (
    <GlassButtonGroup material="clear" tint={tint} aria-label={label}>
      <GroupContext.Provider value>{children}</GroupContext.Provider>
    </GlassButtonGroup>
  );
}

function GroupedButton({ icon, children, title, disabled, onClick }: ButtonProps) {
  const word = icon && typeof children === "string" ? children : undefined;
  return (
    <GlassButtonGroupItem aria-label={word} title={title ?? word} disabled={disabled} onClick={onClick} className={word && "!px-2.5"}>
      {word ? icon : children}
    </GlassButtonGroupItem>
  );
}

function BarButton({ variant = "secondary", size = "md", loading = false, icon, children, className, disabled, ...rest }: ButtonProps) {
  const tint = useClearTint();
  const word = icon && typeof children === "string" ? children : undefined;
  const primary = variant === "primary";
  const height = size === "lg" ? "lg" : "md";
  return (
    <GlassButton
      // UI SDK types its click handler for any element; ours are written for a button, which this is.
      {...(rest as Partial<ComponentProps<typeof GlassButton>>)}
      size={height}
      material={primary ? "tinted" : "clear"}
      tint={tint}
      icon={word && !loading ? icon : undefined}
      aria-label={word ?? rest["aria-label"]}
      title={rest.title ?? word}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      className={cn(primary && "bg-primary text-on-primary", variant === "danger" && "!text-danger", word && "w-10 !px-0", className)}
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
  const tint = useClearTint();
  if (!useInBar()) {
    return (
      <Link href={href} data-glass-host="" data-flat="" className={cn(CAPSULE, QUIET, "h-8 px-4 hover:bg-button-2")}>
        <FlatMotion />
        {children}
      </Link>
    );
  }
  return (
    <GlassButton asChild tint={tint}>
      <Link href={href}>{children}</Link>
    </GlassButton>
  );
}

/** The way back: a chevron alone in a circle. */
export function GlassBackLink({ href, label, className, children }: { href: string; label: string; className?: string; children: ReactNode }) {
  const tint = useClearTint();
  const link = (
    <Link href={href} aria-label={label} title={label}>
      {children}
    </Link>
  );
  if (useInBar()) {
    return (
      <GlassButton asChild tint={tint} className={cn("w-10 !px-0", className)}>
        {link}
      </GlassButton>
    );
  }
  return (
    <Link href={href} aria-label={label} title={label} data-glass-host="" data-flat="" className={cn(CAPSULE, QUIET, "size-10 hover:bg-button-2 [&_svg]:size-4", className)}>
      <FlatMotion />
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
        "inline-flex h-8 cursor-text items-center gap-2 rounded-full border border-line-strong bg-surface px-3 text-[13px] text-ink transition-[border-color,box-shadow] duration-press [&_svg]:size-3.5",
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

/** What stands in for a bar's glass until it is drawn, which can take seconds: the kit's own ground for its tabs. */
export const BAR_GROUND = "bg-white/70 backdrop-blur-md dark:bg-neutral-800/70";

/** The chosen tab of such a bar in Liquid. The kit takes the moving lens's colour from it and leaves out its alpha, so it has to be solid. */
export const LIQUID_CHOSEN = "bg-[#e9e9eb] dark:bg-neutral-600";

/** As in the kit's tabs: the lens takes the light of a press, not the bar under it. */
const BAR_OPTICS = { pointerLight: false };

/** The glass of a bar of tabs, in every type. It has to be the first child of its `data-glass-host`. */
export function BarGlass() {
  const tint = useClearTint();
  return <GlassLayer swell={false} tint={tint} blur={tint === undefined ? undefined : 0} optics={BAR_OPTICS} />;
}

/**
 * What opens or arrives over the page by itself: the Updates panel, a tip, Undo. It holds words, so in every type of glass it is
 * the milky one. `plain` is its look where there is no glass.
 */
export function FloatingPanel({ className, plain, children, ...rest }: ComponentProps<"div"> & { plain: string }) {
  if (!useGlass())
    return (
      <div {...rest} className={cn(className, plain)}>
        {children}
      </div>
    );
  // The tint comes from `tuneGlass`: through --glass-tint a dark one would turn the panel dark under dark words.
  return <GlassCard {...rest} surface="frosted" tintAmount="tinted" className={cn("rounded-[20px] text-ink shadow-float [--glass-tint:initial]", className)}>
      {/* Words are read on it, whatever picture lies behind: a ground of its own over the glass, which shows at its rim. */}
      <span aria-hidden="true" data-panel-ground className="pointer-events-none absolute inset-px -z-1 rounded-[inherit] bg-white/82 dark:bg-[rgb(36_36_38/0.86)]" />
      {children}
    </GlassCard>
}

export function GlassSegmented({ label, options, value, onChange, className }: { label: string; options: SegmentedOption[]; value: string; onChange: (value: string) => void; className?: string }) {
  const bar = useInBar();
  // The kit's Liquid tabs have a flat track, which over pictures is neither glass nor a ground. So in a bar they get glass under them.
  const under = useClearTint() !== undefined && bar;
  const width = cn("max-w-full flex-none", !className?.includes("w-full") && "w-fit", className);
  const tabs = (
    <GlassTabs
      aria-label={label}
      value={value}
      onValueChange={onChange}
      size={bar ? "md" : "sm"}
      // The track of Hybrid and Frosted is glass. On a page every type has Liquid's, a flat fill, and its lens, drawn only while held, is the same one.
      surface={bar ? undefined : "liquid"}
      // The lens keeps the colour a label has the moment it is chosen, so that colour must not fade in.
      className={cn("[&_[role=radio]]:transition-none!", under ? "w-full bg-transparent [&_[role=radio]]:text-ink" : width)}
      highlightClassName={under ? LIQUID_CHOSEN : undefined}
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
  if (!under) return tabs;
  return (
    <span data-glass-host="" className={cn("inline-flex rounded-full", BAR_GROUND, width)}>
      <BarGlass />
      {tabs}
    </span>
  );
}

/** `GlassPicker` on a page: the same motion, on a painted button whose list has its colour. */
export function FlatPicker<Value extends string>(props: SelectProps<Value>) {
  const root = useRef<HTMLSpanElement>(null);
  // The kit reads its list's colour from a control painted by its owner, which GlassSelect has no prop for.
  useLayoutEffect(() => root.current?.querySelector("[data-glass-host]")?.setAttribute("data-glass-fill", ""), []);
  return (
    <span ref={root} data-flat="" className="contents">
      <GlassPicker
        {...props}
        className={cn(
          "[&_[data-glass-host]]:h-8! [&_[data-glass-host]]:border-transparent! [&_[data-glass-host]]:bg-[#dbdbdf]! dark:[&_[data-glass-host]]:bg-[#404044]! [&_[data-glass-host]]:text-ink!",
          props.className,
        )}
      />
    </span>
  );
}

/** One choice among a few, in a bar: the kit's select, whose list swells out of the button and lets go of it. */
export function GlassPicker<Value extends string>({ label, value, options, onChange, disabled, className }: SelectProps<Value>) {
  return (
    <span className={cn("inline-grid max-w-full flex-none", className)}>
      {/* The kit's list is as wide as its button: these make the button wide enough for the longest choice. */}
      {options.map((option) => (
        <span
          key={option.value}
          aria-hidden="true"
          data-text={option.label}
          className="invisible col-start-1 row-start-1 h-0 overflow-hidden px-7 text-[15px] font-semibold whitespace-nowrap before:content-[attr(data-text)]"
        />
      ))}
      <GlassSelect
        label={label}
        value={value}
        disabled={disabled}
        onValueChange={(next) => next !== null && onChange(next as Value)}
        options={options.map((option) => ({ ...option }))}
        className={cn(
          "relative col-start-1 row-start-1 w-full! min-w-0 gap-0! [&>:first-child]:sr-only",
          "[&>[data-glass-host]]:h-10 [&>[data-glass-host]]:gap-2 [&>[data-glass-host]]:pr-3 [&>[data-glass-host]]:pl-4 [&>[data-glass-host]]:text-[13px] [&>[data-glass-host]]:font-semibold [&>[data-glass-host]>span]:truncate",
        )}
      />
    </span>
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

/** The motion of the app's dialogs, over the kit's own, which comes from further away and past its end. */
const PANE_MOTION =
  "[transition:opacity_var(--transition-duration-dialog)_var(--ease-out),scale_var(--transition-duration-dialog)_var(--ease-out)]! data-[starting-style]:scale-[0.97]! motion-reduce:data-[starting-style]:scale-100! data-[ending-style]:[transition-duration:var(--transition-duration-exit)]!";

/**
 * A dialog of the kit, with its edge and buttons, on solid ground: it holds text to read, so nothing of the page
 * shows through, whatever Settings → Glass says. It hangs from the body: in the
 * viewer it would take the viewer's light words. The pane never scrolls, or its glass would go with it: what is in it does,
 * clipped so that the focus rings round its buttons don't count as something to scroll to;
 * or with `listScrolls` only the list in it, which then gives way in a low window.
 */
export function PaneDialog({ open, onClose, width = "form", listScrolls = false, still = false, dark = false, children }: { open: boolean; onClose: () => void; width?: "alert" | "form" | "wide"; listScrolls?: boolean; still?: boolean; dark?: boolean; children: ReactNode }) {
  const [pane, setPane] = useState<HTMLElement | null>(null);
  return (
    <GlassDialog
      alert={width === "alert"}
      container={typeof document === "undefined" ? undefined : document.body}
      open={open}
      onOpenChange={(next: boolean) => {
        if (!next) onClose();
      }}
    >
      <GlassDialogContent
        tint={1}
        data-whole-pixels
        style={{ "--pane-width": width === "wide" ? "32rem" : width === "alert" ? "20rem" : "28rem", "--pixel": typeof window === "undefined" ? "1px" : `${1 / window.devicePixelRatio}px`, ...(dark ? { "--glass-tint": "#1c1c1e" } : null) } as CSSProperties}
        // The kit takes light or dark from the page behind, which is light round a dark viewer: `--glass-tint` tells it, as in the viewer.
        data-theme={dark ? "dark" : undefined}
        data-still={still ? "" : undefined}
        className={cn("z-[56] text-ink", still ? "[transition:none]! data-[starting-style]:scale-100! data-[starting-style]:opacity-100!" : PANE_MOTION)}
      >
        <span data-pane-ground aria-hidden className="pointer-events-none absolute inset-px -z-1 rounded-[inherit] bg-surface" />
        <div data-pane-scroll className={cn("relative -mx-[22px] flex min-h-0 flex-col gap-4 px-[22px]", listScrolls ? "-my-1.5 py-1.5" : "-my-3.5", listScrolls ? "" : "overflow-x-hidden overflow-y-auto")}>
          <PaneContext.Provider value={pane}>
            {listScrolls ? children : <div className="-mx-[22px] flex flex-none flex-col gap-4 overflow-clip px-[22px] py-3.5">{children}</div>}
          </PaneContext.Provider>
        </div>
        {/* Outside the part that scrolls, which would cut a list off. */}
        <div ref={setPane} data-pane-lists className="absolute top-0 left-0" />
      </GlassDialogContent>
    </GlassDialog>
  );
}

export function GlassAlert({ open, onCancel, title, children, confirmLabel, onConfirm, busy = false, dark }: AlertProps) {
  return (
    <PaneDialog dark={dark} width="alert" open={open} onClose={() => !busy && onCancel()}>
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

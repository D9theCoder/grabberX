"use client";

import Link from "next/link";
import { useState } from "react";
import type { ReactNode } from "react";
import { Button as BaseButton, buttonVariants } from "@/components/shadcn/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/shadcn/alert-dialog";
import { cn as merge } from "@/components/shadcn/cn";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/shadcn/card";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/shadcn/dialog";
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel, FieldTitle } from "@/components/shadcn/field";
import { Input } from "@/components/shadcn/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/shadcn/input-group";
import { Kbd } from "@/components/shadcn/kbd";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/shadcn/select";
import { Slider } from "@/components/shadcn/slider";
import { Spinner } from "@/components/shadcn/spinner";
import { Switch } from "@/components/shadcn/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/shadcn/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/shadcn/tooltip";
import { SearchIcon } from "@/components/icons";
import type { ToolbarButtonProps } from "@/components/gallery/toolbar";
import type { AlertProps } from "@/components/ui/alert";
import type { ButtonProps } from "@/components/ui/button";
import type { GroupProps, RowProps } from "@/components/ui/group";
import { InfoTip } from "@/components/ui/info-tip";
import { SavedMark } from "@/components/ui/saved-mark";
import type { SearchFieldProps } from "@/components/ui/search-field";
import type { SegmentedOption } from "@/components/ui/segmented";
import type { SelectProps } from "@/components/ui/select";
import type { SwitchProps } from "@/components/ui/switch";
import type { TextFieldProps } from "@/components/ui/text-field";
import { cn } from "@/lib/cn";

/*
 * The app's controls drawn with shadcn/ui (docs/DESIGN.md §2.1). Each takes what its Classic twin takes. The components
 * are in src/components/shadcn; classes given to them here place and size them, and leave their look alone.
 */

const VARIANTS = { primary: "default", secondary: "outline", plain: "ghost", ghost: "ghost", danger: "destructive" } as const;
const SIZES = { lg: "lg", md: "default", sm: "sm" } as const;

export function ShadcnButton({ variant = "secondary", size = "md", loading = false, icon, children, disabled, className, ...rest }: ButtonProps) {
  const content = (
    <>
      {icon}
      {children}
    </>
  );
  return (
    <BaseButton
      {...rest}
      data-button={variant}
      variant={VARIANTS[variant]}
      size={SIZES[size]}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(size === "lg" && "min-w-37.5", className)}
    >
      {loading ? (
        <span className="relative inline-flex items-center">
          {/* Transparent, not hidden: it still names the button and still sizes it. */}
          <span className="inline-flex items-center gap-1.5 opacity-0">{content}</span>
          <Spinner aria-hidden="true" role={undefined} aria-label={undefined} className="absolute inset-0 m-auto" />
        </span>
      ) : (
        content
      )}
    </BaseButton>
  );
}

export function ShadcnLink({ href, children }: { href: string; children: string }) {
  return (
    <Link href={href} data-slot="button" className={merge(buttonVariants({ variant: VARIANTS.secondary }))}>
      {children}
    </Link>
  );
}

/** One choice of a few. A toggle group by its looks; to a screen reader, and to the arrow keys, radio buttons. */
export function ShadcnSegmented({ label, options, value, onChange, size, className }: { label: string; options: SegmentedOption[]; value: string; onChange: (value: string) => void; size?: "md" | "sm"; className?: string }) {
  return (
    <ToggleGroup
      role="radiogroup"
      aria-label={label}
      variant="outline"
      size={size === "sm" ? "sm" : "default"}
      spacing={0}
      value={[value]}
      onValueChange={(next) => {
        // Pressing the chosen one again takes nothing away: one of them always holds.
        const chosen = next.at(-1);
        if (chosen !== undefined) onChange(String(chosen));
      }}
      className={cn("max-w-full", className)}
    >
      {options.map((option) => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          role="radio"
          aria-checked={option.value === value}
          aria-pressed={undefined}
          aria-label={option.icon ? option.label : undefined}
          title={option.title ?? (option.icon ? option.label : undefined)}
          disabled={option.disabled}
          className={cn("aria-checked:bg-muted", className?.includes("w-full") && "min-w-0 flex-1")}
        >
          {option.icon ?? option.label}
          {option.tag ? <span className="text-xs text-muted-foreground">{option.tag}</span> : null}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

export function ShadcnSelect<Value extends string>({ label, value, options, onChange, disabled, className }: SelectProps<Value>) {
  return (
    <Select
      items={options}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onChange(next as Value);
      }}
    >
      <SelectTrigger aria-label={label} size="sm" className={cn("max-w-full", className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end" alignItemWithTrigger={false} className="w-auto min-w-[max(var(--anchor-width),11rem)]">
        <SelectGroup>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
              {option.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

export function ShadcnAlert({ open, onCancel, title, children, confirmLabel, onConfirm, busy = false, dark }: AlertProps) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
    >
      <AlertDialogContent data-theme={dark ? "dark" : undefined}>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">{title}</AlertDialogTitle>
          {children ? <AlertDialogDescription render={<div />}>{children}</AlertDialogDescription> : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          {/* Not a closing button: the dialog stays while the work runs, and the caller closes it. */}
          <AlertDialogAction variant="destructive" disabled={busy} aria-busy={busy || undefined} onClick={onConfirm}>
            {busy ? <Spinner data-icon="inline-start" /> : null}
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A dialog whose content brings its own buttons, or, with `done`, one to leave it. */
export function ShadcnDialog({ open, title, wide, listScrolls = false, still = false, onClose, done = false, children }: { open: boolean; title: ReactNode; wide?: boolean; listScrolls?: boolean; still?: boolean; onClose: () => void; done?: boolean; children: ReactNode }) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent data-still={still ? "" : undefined} className={cn(wide && "sm:max-w-lg", listScrolls && "flex max-h-[calc(100dvh-2rem)] flex-col", still && "animate-none! duration-0!")}>
        <DialogHeader>
          <DialogTitle className="pr-8 break-words">{title}</DialogTitle>
        </DialogHeader>
        {done ? <div className="flex max-h-[70dvh] min-h-0 flex-col gap-4 overflow-y-auto">{children}</div> : children}
        {done ? (
          <DialogFooter>
            <DialogClose render={<BaseButton />}>Done</DialogClose>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

const DIVIDERS =
  "[&>*]:relative [&>*+*]:before:pointer-events-none [&>*+*]:before:absolute [&>*+*]:before:inset-x-0 [&>*+*]:before:top-0 [&>*+*]:before:h-px [&>*+*]:before:bg-border [&>*+*]:before:content-['']";

export function ShadcnGroup({ title, info, foot, children, className }: GroupProps) {
  return (
    <section className={cn("flex min-w-0 flex-col", className)}>
      <Card className="gap-0 py-0">
        {title ? (
          <CardHeader className="border-b py-3">
            <CardTitle className="flex items-center">
              <h2 data-group-title className="m-0">
                {title}
              </h2>
              {info ? <InfoTip about={title}>{info}</InfoTip> : null}
            </CardTitle>
          </CardHeader>
        ) : null}
        <CardContent data-group-box className={cn("px-0", DIVIDERS)}>
          {children}
        </CardContent>
        {foot ? (
          <CardFooter data-group-foot className="py-3 text-muted-foreground">
            <div className="min-w-0 flex-1">{foot}</div>
          </CardFooter>
        ) : null}
      </Card>
    </section>
  );
}

export function ShadcnRow({ label, info, hint, hintTone = "default", htmlFor, children, className, saved, stacked }: RowProps) {
  const danger = hintTone === "danger" && Boolean(hint);
  return (
    <Field
      data-row
      data-invalid={danger || undefined}
      orientation={stacked ? "vertical" : "horizontal"}
      className={cn("min-h-13 gap-x-4 gap-y-2 px-4 py-3", !stacked && "flex-wrap", !hint && "has-[>[data-slot=field-content]]:items-center", className)}
    >
      <FieldContent className={cn("min-w-0", !stacked && "grow basis-56")}>
        <div className="flex items-center">
          {htmlFor ? (
            <FieldLabel htmlFor={htmlFor} className="min-w-0 break-words">
              {label}
            </FieldLabel>
          ) : (
            <FieldTitle className="min-w-0 break-words">{label}</FieldTitle>
          )}
          {info ? <InfoTip about={String(label)}>{info}</InfoTip> : null}
          {saved === undefined ? null : <SavedMark on={saved} />}
        </div>
        {hint ? danger ? <FieldError>{hint}</FieldError> : <FieldDescription>{hint}</FieldDescription> : null}
      </FieldContent>
      {children ? <div className={cn("flex min-w-0 max-w-full items-center gap-2", stacked ? "w-full" : "ml-auto")}>{children}</div> : null}
    </Field>
  );
}

export function ShadcnSwitch({ id, label, info, hint, hintTone = "default", changed = false, onReset, checked, onChange, disabled, className, saved }: SwitchProps & { id: string }) {
  const danger = hintTone === "danger";
  return (
    <Field data-disabled={disabled || undefined} orientation="horizontal" className={cn("gap-4", className?.includes("min-h-11.5") ? "min-h-13 px-4 py-3" : "py-2.5")}>
      <FieldContent>
        <div className="flex items-center">
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          {info ? <InfoTip about={label}>{info}</InfoTip> : null}
          {saved === undefined ? null : <SavedMark on={saved} />}
        </div>
        {hint && danger ? <FieldError>{hint}</FieldError> : null}
        {(hint && !danger) || changed ? (
          <FieldDescription>
            {danger ? null : hint}
            {changed ? (
              <>
                {" "}
                Changed ·{" "}
                <button type="button" onClick={onReset} className="underline underline-offset-4 hover:text-foreground">
                  Reset
                </button>
              </>
            ) : null}
          </FieldDescription>
        ) : null}
      </FieldContent>
      <Switch id={id} data-switch checked={checked} disabled={disabled} onCheckedChange={(next) => onChange(next)} />
    </Field>
  );
}

export function ShadcnTextField({ label, tag, hint, error, prefix, mono, className, id, disabled, ...rest }: TextFieldProps & { id: string }) {
  const message = error ?? hint;
  const control = {
    id,
    disabled,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": message ? `${id}-hint` : undefined,
    className: mono ? "font-mono" : undefined,
    ...rest,
  };
  return (
    <Field data-invalid={error ? true : undefined} data-disabled={disabled || undefined} className={className}>
      <FieldLabel htmlFor={id}>
        {label}
        {tag ? <span className="text-xs text-muted-foreground">{tag}</span> : null}
      </FieldLabel>
      {prefix ? (
        <InputGroup>
          <InputGroupAddon>
            <InputGroupText>{prefix}</InputGroupText>
          </InputGroupAddon>
          <InputGroupInput {...control} />
        </InputGroup>
      ) : (
        <Input {...control} />
      )}
      {error ? <FieldError id={`${id}-hint`}>{error}</FieldError> : hint ? <FieldDescription id={`${id}-hint`}>{hint}</FieldDescription> : null}
    </Field>
  );
}

export function ShadcnSearch({ label, placeholder = "Search", value, onChange, onKeyDown, shortcut, className, ref }: SearchFieldProps) {
  return (
    <InputGroup data-search className={className}>
      <InputGroupInput
        ref={ref}
        type="search"
        aria-label={label}
        aria-keyshortcuts={shortcut}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <InputGroupAddon>
        <SearchIcon />
      </InputGroupAddon>
      {shortcut && value === "" ? (
        <InputGroupAddon align="inline-end">
          <Kbd>{shortcut}</Kbd>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
  );
}

export function ShadcnToolbarButton({ label, pressed, shortcut, tip, children, type = "button", className, ...rest }: ToolbarButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <BaseButton
            {...rest}
            type={type}
            variant={pressed ? "secondary" : "ghost"}
            size={typeof children === "object" ? "icon-lg" : "default"}
            aria-label={label}
            aria-keyshortcuts={shortcut}
            aria-pressed={pressed}
            className={className}
          />
        }
      >
        {children}
      </TooltipTrigger>
      {tip === "none" ? null : (
        <TooltipContent>
          {label}
          {shortcut ? <Kbd>{shortcut}</Kbd> : null}
        </TooltipContent>
      )}
    </Tooltip>
  );
}

export interface ShadcnSliderProps {
  label: string;
  valueText?: string;
  title?: string;
  min?: number;
  max: number;
  step: number;
  value: number;
  disabled?: boolean;
  onChange: (value: number) => void;
  onDoubleClick?: () => void;
  onPointerStart?: () => void;
  onPointerDone?: () => void;
  className?: string;
}

export function ShadcnSlider({ label, valueText, title, min = 0, max, step, value, disabled, onChange, onDoubleClick, onPointerStart, onPointerDone, className }: ShadcnSliderProps) {
  const [dragging, setDragging] = useState(false);
  return (
    <div
      title={title}
      onDoubleClick={onDoubleClick}
      onPointerDown={() => {
        setDragging(true);
        onPointerStart?.();
      }}
      onLostPointerCapture={() => setDragging(false)}
      className={cn("flex items-center", dragging && "cursor-grabbing", className)}
    >
      <Slider
        aria-label={label}
        valueText={valueText}
        min={min}
        // Before a video says how long it is there is nothing to slide along, and a slider of no length is an error.
        max={max > min ? max : min + 1}
        step={step}
        value={[value]}
        disabled={disabled}
        onValueChange={(next) => onChange(Array.isArray(next) ? next[0]! : next)}
        onValueCommitted={() => onPointerDone?.()}
      />
    </div>
  );
}

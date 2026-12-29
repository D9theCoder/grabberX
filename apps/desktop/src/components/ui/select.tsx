"use client";

import type { CSSProperties } from "react";
import { Select as Base } from "@base-ui/react/select";
import { CheckIcon, UpDownIcon } from "@/components/icons";
import { useGlass, useShadcn } from "@/components/look-provider";
import { CAPSULE, GlassPicker, PRESSES, QUIET, useInBar, usePane } from "@/components/ui/glass";
import { ShadcnSelect } from "@/components/ui/shadcn";
import { cn } from "@/lib/cn";

export interface SelectOption<Value extends string = string> {
  value: Value;
  label: string;
  disabled?: boolean;
}

export interface SelectProps<Value extends string> {
  /** Accessible name of the control. */
  label: string;
  value: Value;
  options: ReadonlyArray<SelectOption<Value>>;
  onChange: (value: Value) => void;
  disabled?: boolean;
  className?: string;
}

/** The choices after this one come in with it, as in the kit's lists. */
const LAST_STAGGERED = 7;

/** A pop-up menu button: the current choice, and the others one press away. */
export function Select<Value extends string>(props: SelectProps<Value>) {
  const { label, value, options, onChange, disabled, className } = props;
  const glass = useGlass();
  const bar = useInBar();
  const pane = usePane();
  if (useShadcn()) return <ShadcnSelect {...props} />;
  if (glass && bar) return <GlassPicker {...props} />;
  return (
    <Base.Root
      items={options}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onChange(next as Value);
      }}
    >
      <Base.Trigger
        aria-label={label}
        data-select
        className={cn(
          glass
            ? cn(CAPSULE, PRESSES, QUIET, "h-8 max-w-full gap-2 px-3 enabled:hover:bg-button-2 data-popup-open:bg-button-2")
            : cn(
                "inline-flex h-control-sm max-w-full flex-none cursor-default items-center gap-2 rounded-sm bg-surface pr-1.5 pl-3 text-label font-normal text-ink shadow-lift select-none",
                "transition-[scale,background-color] duration-140 ease-out active:scale-[0.98] data-disabled:opacity-40",
              ),
          className,
        )}
      >
        <Base.Value className="truncate" />
        <Base.Icon className="flex-none text-ink-2">
          <UpDownIcon className="size-3.5" />
        </Base.Icon>
      </Base.Trigger>
      <Base.Portal container={pane}>
        <Base.Positioner sideOffset={5} align="end" alignItemWithTrigger={false} className="z-[60] outline-none">
          <Base.Popup
            data-glass="menu"
            data-picker-list=""
            className={cn(
              "max-h-[min(var(--available-height),360px)] min-w-[max(var(--anchor-width),176px)] origin-(--transform-origin) overflow-y-auto rounded-[10px] bg-surface p-1.25 text-ink shadow-float outline-none",
              // In Liquid Glass it springs open at the chosen tempo (`data-picker-list` in glass.css).
              !glass && "transition-[scale,opacity] duration-180 ease-out data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-120",
            )}
          >
            <Base.List>
              {options.map((option, place) => (
                <Base.Item
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled}
                  data-menu-item
                  style={{ "--place": Math.min(place, LAST_STAGGERED) } as CSSProperties}
                  className="grid h-7 pointer-coarse:h-11 cursor-default grid-cols-[14px_minmax(0,1fr)] items-center gap-x-1.5 rounded-sm pr-4 pl-1.5 text-label font-normal outline-none select-none data-disabled:text-ink-3 data-highlighted:bg-primary data-highlighted:text-on-primary"
                >
                  <Base.ItemIndicator className="col-start-1">
                    <CheckIcon strokeWidth={2.25} className="size-3.5" />
                  </Base.ItemIndicator>
                  <Base.ItemText className="col-start-2 truncate">{option.label}</Base.ItemText>
                </Base.Item>
              ))}
            </Base.List>
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

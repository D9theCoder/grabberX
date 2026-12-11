"use client";

import { useId, useState } from "react";
import type { ReactNode } from "react";
import { useGlass } from "@/components/look-provider";
import { GlassSwitch } from "@/components/ui/glass";
import { SavedMark } from "@/components/ui/saved-mark";
import { cn } from "@/lib/cn";

export interface SwitchProps {
  label: string;
  hint?: ReactNode;
  /** Color the hint like a warning the user must read, e.g. "Overwrite existing files". */
  hintTone?: "default" | "danger";
  /** Shows "Changed · Reset" after the hint while the value differs from the default. */
  changed?: boolean;
  onReset?: () => void;
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
  /** True shows "Saved" beside the name. The place is kept while false. */
  saved?: boolean;
}

export function Switch({
  label,
  hint,
  hintTone = "default",
  changed = false,
  onReset,
  checked,
  defaultChecked = false,
  onChange,
  disabled,
  className,
  saved,
}: SwitchProps) {
  const id = useId();
  const glass = useGlass();
  const [inner, setInner] = useState(defaultChecked);
  const current = checked ?? inner;

  function set(next: boolean) {
    if (checked === undefined) setInner(next);
    onChange?.(next);
  }

  return (
    <div className={cn("flex min-h-10 items-center justify-between gap-4 py-2", className)}>
      <div className="flex flex-col gap-0.5">
        <div className="flex items-start">
          {glass ? (
            // The kit's switch makes its own id, so the name beside it can't point at it with htmlFor.
            <span aria-hidden="true" onClick={() => !disabled && set(!current)} className="cursor-pointer text-body text-ink select-none">
              {label}
            </span>
          ) : (
            <label htmlFor={id} className="text-body text-ink">
              {label}
            </label>
          )}
          {saved === undefined ? null : <SavedMark on={saved} />}
        </div>
        {hint || changed ? (
          <span className={cn("text-small", hintTone === "danger" ? "text-danger" : "text-ink-2")}>
            {hint}
            {changed ? (
              <>
                {hint ? " " : null}
                <span className="text-ink-2">
                  Changed ·{" "}
                  <button type="button" onClick={onReset} className="underline underline-offset-2 hover:text-ink">
                    Reset
                  </button>
                </span>
              </>
            ) : null}
          </span>
        ) : null}
      </div>
      {glass ? (
        <GlassSwitch label={label} checked={current} disabled={disabled} onChange={set} />
      ) : (
        <button
          id={id}
          type="button"
          role="switch"
          data-switch
          aria-checked={current}
          disabled={disabled}
          onClick={() => set(!current)}
          className={cn(
            "relative h-5.5 w-9.5 flex-none cursor-pointer rounded-full bg-switch-off p-0",
            "transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-40",
            "after:absolute after:top-0.5 after:left-0.5 after:size-4.5 after:rounded-full after:bg-knob after:shadow-lift after:content-['']",
            "after:transition-transform after:duration-240 after:ease-slide",
            "aria-checked:bg-primary aria-checked:after:translate-x-4 aria-checked:after:bg-knob-on",
            // iOS proportions on the phone, with a taller area to hit.
            "phone:h-7.75 phone:w-12.75 phone:after:size-6.75 phone:aria-checked:after:translate-x-5",
            "phone:before:absolute phone:before:-inset-2 phone:before:content-['']",
          )}
        />
      )}
    </div>
  );
}

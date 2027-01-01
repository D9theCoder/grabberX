"use client";

import { useId } from "react";
import type { ReactNode } from "react";
import { useGlass, useShadcn } from "@/components/look-provider";
import { GlassSwitch } from "@/components/ui/glass";
import { InfoTip } from "@/components/ui/info-tip";
import { SavedMark } from "@/components/ui/saved-mark";
import { ShadcnSwitch } from "@/components/ui/shadcn";
import { cn } from "@/lib/cn";

export interface SwitchProps {
  label: string;
  /** Background, behind an ⓘ beside the name. */
  info?: ReactNode;
  hint?: ReactNode;
  /** Color the hint like a warning the user must read, e.g. "Overwrite existing files". */
  hintTone?: "default" | "danger";
  /** Shows "Changed · Reset" after the hint while the value differs from the default. */
  changed?: boolean;
  onReset?: () => void;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
  /** True shows "Saved" beside the name. The place is kept while false. */
  saved?: boolean;
}

export function Switch(props: SwitchProps) {
  const id = useId();
  return useShadcn() ? <ShadcnSwitch {...props} id={id} /> : <OwnSwitch {...props} id={id} />;
}

function OwnSwitch({
  id,
  label,
  info,
  hint,
  hintTone = "default",
  changed = false,
  onReset,
  checked,
  onChange,
  disabled,
  className,
  saved,
}: SwitchProps & { id: string }) {
  const glass = useGlass();
  return (
    <div className={cn("flex min-h-10 items-center justify-between gap-4 py-2.5", className)}>
      <div className="flex flex-col gap-0.5">
        <div className="flex items-start">
          {glass ? (
            // The kit's switch makes its own id, so the name beside it can't point at it with htmlFor.
            <span aria-hidden="true" onClick={() => !disabled && onChange(!checked)} className="cursor-pointer text-body text-ink select-none">
              {label}
            </span>
          ) : (
            <label htmlFor={id} className="text-body text-ink">
              {label}
            </label>
          )}
          {info ? <InfoTip about={label}>{info}</InfoTip> : null}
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
        <GlassSwitch label={label} checked={checked} disabled={disabled} onChange={onChange} />
      ) : (
        <button
          id={id}
          type="button"
          role="switch"
          data-switch
          aria-checked={checked}
          disabled={disabled}
          onClick={() => onChange(!checked)}
          className={cn(
            "relative h-5.5 w-9.5 flex-none cursor-pointer rounded-full bg-switch-off p-0",
            "transition-colors duration-menu disabled:cursor-not-allowed disabled:opacity-40",
            "after:absolute after:top-0.5 after:left-0.5 after:size-4.5 after:rounded-full after:bg-knob after:shadow-lift after:content-['']",
            "after:transition-transform after:duration-dialog after:ease-slide",
            "aria-checked:bg-primary aria-checked:after:translate-x-4 aria-checked:after:bg-knob-on",
          )}
        />
      )}
    </div>
  );
}

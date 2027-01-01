"use client";

import { useId } from "react";
import type { InputHTMLAttributes, ReactNode, Ref } from "react";
import { useGlass, useShadcn } from "@/components/look-provider";
import { FieldInput } from "@/components/ui/field-input";
import { ShadcnTextField } from "@/components/ui/shadcn";
import { cn } from "@/lib/cn";

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "prefix"> {
  label: string;
  /** Quiet qualifier after the label, e.g. "beta" for the site being typed into. */
  tag?: string;
  hint?: ReactNode;
  /** Replaces the hint and turns the border danger. */
  error?: string;
  /** Fixed text before the input, e.g. "@". */
  prefix?: string;
  /** Use the mono family (handles, paths, sizes like 2M). */
  mono?: boolean;
  ref?: Ref<HTMLInputElement>;
}

export function TextField({ id, ...props }: TextFieldProps) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  return useShadcn() ? <ShadcnTextField {...props} id={fieldId} /> : <OwnTextField {...props} id={fieldId} />;
}

function OwnTextField({
  label,
  tag,
  hint,
  error,
  prefix,
  mono,
  className,
  id: fieldId,
  disabled,
  ...rest
}: TextFieldProps & { id: string }) {
  const hintId = `${fieldId}-hint`;
  const message = error ?? hint;
  const glass = useGlass();

  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <label htmlFor={fieldId} className="text-label text-ink">
        {label}
        {tag ? <span className="ml-1.5 text-xs text-ink-2">{tag}</span> : null}
      </label>
      {glass ? (
        <FieldInput
          id={fieldId}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={message ? hintId : undefined}
          clearable
          start={prefix}
          glassClassName="w-full"
          inputClassName={cn(mono && "font-mono text-code")}
          {...rest}
        />
      ) : (
        <div
          data-field
          className={cn(
            "flex h-control items-center rounded-md border bg-surface transition-[border-color,box-shadow] duration-press",
            error
              ? "border-danger focus-within:shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-danger)_40%,transparent)]"
              : "border-line-strong focus-within:border-link focus-within:shadow-[0_0_0_3px_var(--color-focus)]",
            disabled && "border-transparent bg-fill",
            mono && "font-mono text-code",
          )}
        >
          {prefix ? (
            <span aria-hidden="true" className="-mr-2 pl-3 font-mono text-code text-ink-2">
              {prefix}
            </span>
          ) : null}
          <input
            id={fieldId}
            disabled={disabled}
            aria-invalid={error ? true : undefined}
            aria-describedby={message ? hintId : undefined}
            className={cn(
              "h-full min-w-0 flex-1 bg-transparent px-2.5 text-label font-normal text-ink outline-none",
              "placeholder:text-ink-2 disabled:cursor-not-allowed disabled:text-ink-3",
              mono && "font-mono text-code",
            )}
            {...rest}
          />
        </div>
      )}
      {message ? (
        <div id={hintId} className={cn("text-small", error ? "text-danger" : "text-ink-2")}>
          {message}
        </div>
      ) : null}
    </div>
  );
}

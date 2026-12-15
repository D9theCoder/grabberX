"use client";

import type { ChangeEvent, InputHTMLAttributes, ReactNode, Ref } from "react";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { useGlass } from "@/components/look-provider";
import { cn } from "@/lib/cn";

export interface FieldInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size" | "prefix"> {
  /** Classic: the input's own classes. */
  className?: string;
  /** Liquid Glass: classes on the glass, i.e. its width and placement. */
  glassClassName?: string;
  /** Liquid Glass: classes on the native input inside the glass. */
  inputClassName?: string;
  /** Liquid Glass: content inside the glass before the text, e.g. "@". */
  start?: ReactNode;
  /** Liquid Glass: the kit's clear droplet. Narrow number fields have no room for it. */
  clearable?: boolean;
  ref?: Ref<HTMLInputElement>;
}

/** A text field: the kit's GlassInput in Liquid Glass, a plain input in Classic. */
export function FieldInput({
  className,
  glassClassName,
  inputClassName,
  start,
  clearable = false,
  value,
  defaultValue,
  onChange,
  ...rest
}: FieldInputProps) {
  const glass = useGlass();
  if (!glass) {
    return <input value={value} defaultValue={defaultValue} onChange={onChange} className={className} {...rest} />;
  }
  return (
    <GlassInput
      size="sm"
      material="tinted"
      clearable={clearable}
      // The kit's field throws a wide shadow, made to stand alone on a form; inside a row it reads as a smudge.
      optics={{ shadow: 0.6, shadowSoftness: 1, shadowOffset: 0.5 }}
      start={start}
      value={value === undefined ? undefined : String(value)}
      defaultValue={defaultValue === undefined ? undefined : String(defaultValue)}
      // The kit reports typing and its clear button through onValueChange; callers read event.target.value.
      onValueChange={(next: string) =>
        onChange?.({ target: { value: next }, currentTarget: { value: next } } as unknown as ChangeEvent<HTMLInputElement>)
      }
      inputClassName={inputClassName}
      className={cn("bg-white text-ink dark:bg-[#48484c]", glassClassName)}
      {...rest}
    />
  );
}

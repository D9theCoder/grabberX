"use client";

import type { ChangeEvent, InputHTMLAttributes, ReactNode, Ref } from "react";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { Input } from "@/components/shadcn/input";
import { useGlass, useHybrid, useShadcn } from "@/components/look-provider";
import { cn } from "@/lib/cn";

export interface FieldInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size" | "prefix"> {
  /** Classic: the input's own classes. */
  className?: string;
  /** shadcn: what places and sizes its Input. */
  shadcnClassName?: string;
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

/** A text field: the kit's GlassInput in Liquid Glass, shadcn's Input there, a plain input in Classic. */
export function FieldInput({
  className,
  shadcnClassName,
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
  const hybrid = useHybrid();
  const shadcn = useShadcn();
  if (shadcn) return <Input value={value} defaultValue={defaultValue} onChange={onChange} className={shadcnClassName} {...rest} />;
  if (!glass) {
    return <input value={value} defaultValue={defaultValue} onChange={onChange} className={className} {...rest} />;
  }
  return (
    <GlassInput
      size="sm"
      material={hybrid ? "clear" : "tinted"}
      clearable={clearable}
      // The kit's Liquid field throws a wide shadow, made to stand alone on a form; inside a row it reads as a smudge.
      optics={hybrid ? undefined : { shadow: 0.6, shadowSoftness: 1, shadowOffset: 0.5 }}
      start={start}
      value={value === undefined ? undefined : String(value)}
      defaultValue={defaultValue === undefined ? undefined : String(defaultValue)}
      // The kit reports typing and its clear button through onValueChange; callers read event.target.value.
      onValueChange={(next: string) =>
        onChange?.({ target: { value: next }, currentTarget: { value: next } } as unknown as ChangeEvent<HTMLInputElement>)
      }
      inputClassName={inputClassName}
      className={cn(!hybrid && "bg-white text-ink dark:bg-[#48484c]", glassClassName)}
      {...rest}
    />
  );
}

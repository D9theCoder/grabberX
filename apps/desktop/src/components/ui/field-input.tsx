"use client";

import type { InputHTMLAttributes, ReactNode, Ref } from "react";
import { Input } from "@/components/shadcn/input";
import { useGlass, useShadcn } from "@/components/look-provider";
import { PaintedField } from "@/components/ui/glass";

export interface FieldInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size" | "prefix"> {
  /** Classic: the input's own classes. */
  className?: string;
  /** shadcn: what places and sizes its Input. */
  shadcnClassName?: string;
  /** Liquid Glass: classes on the capsule, i.e. its width and placement. */
  glassClassName?: string;
  /** Liquid Glass: classes on the native input inside it. */
  inputClassName?: string;
  /** Liquid Glass: content before the text, e.g. "@". */
  start?: ReactNode;
  /** Liquid Glass: a button that empties it. Narrow number fields have no room for it. */
  clearable?: boolean;
  ref?: Ref<HTMLInputElement>;
}

/** A text field: a painted capsule in Liquid Glass, shadcn's Input there, a plain input in Classic. */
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
  const shadcn = useShadcn();
  if (shadcn) return <Input value={value} defaultValue={defaultValue} onChange={onChange} className={shadcnClassName} {...rest} />;
  if (!glass) {
    return <input value={value} defaultValue={defaultValue} onChange={onChange} className={className} {...rest} />;
  }
  return (
    <PaintedField start={start} clearable={clearable} value={value} defaultValue={defaultValue} onChange={onChange} inputClassName={inputClassName} className={glassClassName} {...rest} />
  );
}

"use client";

import { InLook } from "@/components/look-provider";
import { GlassSlider } from "@/components/ui/glass";
import { ShadcnSlider } from "@/components/ui/shadcn";

export interface SliderProps {
  label: string;
  /** What the value reads as, e.g. "5 GB". */
  valueText: string;
  max: number;
  value: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}

/** A slider over `0..max` in whole steps, in the current look. */
export function Slider({ label, valueText, max, value, disabled, onChange }: SliderProps) {
  return (
    <InLook
      classic={
        <input
          type="range"
          aria-label={label}
          aria-valuetext={valueText}
          min={0}
          max={max}
          step={1}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(Number(event.target.value))}
          className="m-0 h-5 w-full accent-primary disabled:opacity-50"
        />
      }
      // The kit has no words for a value, so the name says it.
      // It has no way to be off either: `inert` keeps the mouse and the keyboard out.
      glass={
        <div inert={disabled} className={disabled ? "opacity-50" : undefined}>
          <GlassSlider label={`${label}, ${valueText}`} max={max} value={value} onChange={onChange} className="w-full" />
        </div>
      }
      shadcn={<ShadcnSlider label={label} valueText={valueText} max={max} step={1} value={value} disabled={disabled} onChange={onChange} className="h-5 w-full" />}
    />
  );
}

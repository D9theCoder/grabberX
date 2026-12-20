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
  onChange: (value: number) => void;
}

/** A slider over `0..max` in whole steps, in the current look. */
export function Slider({ label, valueText, max, value, onChange }: SliderProps) {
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
          onChange={(event) => onChange(Number(event.target.value))}
          className="m-0 h-5 w-full accent-primary"
        />
      }
      // The kit has no words for a value, so the name says it.
      glass={<GlassSlider label={`${label}, ${valueText}`} max={max} value={value} onChange={onChange} className="w-full" />}
      shadcn={<ShadcnSlider label={label} valueText={valueText} max={max} step={1} value={value} onChange={onChange} className="h-5 w-full" />}
    />
  );
}

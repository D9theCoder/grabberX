"use client";

import { useLayoutEffect, useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { useGlass, useShadcn } from "@/components/look-provider";
import { GlassSegmented } from "@/components/ui/glass";
import { ShadcnSegmented } from "@/components/ui/shadcn";
import { cn } from "@/lib/cn";
import { useHydrated } from "@/lib/use-hydrated";

export interface SegmentedOption {
  value: string;
  label: string;
  tag?: string;
  /** Tooltip, e.g. the file extensions an option covers. */
  title?: string;
  disabled?: boolean;
  /** Shown in place of the label in Liquid Glass and shadcn. */
  icon?: ReactNode;
}

export interface SegmentedProps {
  /** Accessible name of the group. */
  label: string;
  options: Array<SegmentedOption | string>;
  value: string;
  onChange: (value: string) => void;
  size?: "md" | "sm";
  className?: string;
}

export function Segmented(props: SegmentedProps) {
  const { label, options, value, onChange, className } = props;
  const glass = useGlass();
  const shadcn = useShadcn();
  const normalized = options.map((option) =>
    typeof option === "string" ? { value: option, label: option } : option,
  );
  if (shadcn) return <ShadcnSegmented label={label} options={normalized} value={value} onChange={onChange} size={props.size} className={className} />;
  // The kit's tabs have no disabled option, so a set that needs one keeps the Classic control.
  if (glass && !normalized.some((option) => option.disabled)) {
    return <GlassSegmented label={label} options={normalized} value={value} onChange={onChange} className={className} />;
  }
  return <ClassicSegmented {...props} options={normalized} />;
}

function ClassicSegmented({
  label,
  options: normalized,
  size = "md",
  className,
  value,
  onChange,
}: Omit<SegmentedProps, "options"> & { options: SegmentedOption[] }) {
  const group = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const keyboard = useRef(false);
  const placed = useRef(false);
  const ready = useHydrated();
  const shape = normalized.map((option) => `${option.value}:${option.label}`).join("|");

  // The thumb is measured from the checked button, so options of any width, wrapped rows included, work.
  useLayoutEffect(() => {
    const root = group.current;
    const knob = thumb.current;
    if (!root || !knob) return;
    const place = (slide: boolean) => {
      const checked = root.querySelector<HTMLElement>('[aria-checked="true"]');
      knob.style.opacity = checked ? "1" : "0";
      if (!checked) return;
      knob.style.transitionDuration = slide ? "" : "0ms";
      knob.style.translate = `${checked.offsetLeft}px ${checked.offsetTop}px`;
      knob.style.width = `${checked.offsetWidth}px`;
      knob.style.height = `${checked.offsetHeight}px`;
    };
    // Arrow keys move at once; a pointer choice slides, so the eye can follow it.
    place(placed.current && !keyboard.current);
    placed.current = true;
    keyboard.current = false;
    // The first call of a new observer reports the current size; only later ones are resizes.
    let first = true;
    const resized = new ResizeObserver(() => {
      if (first) first = false;
      else place(false);
    });
    resized.observe(root);
    return () => resized.disconnect();
  }, [value, shape]);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (!step) return;
    event.preventDefault();
    keyboard.current = true;

    let next = index;
    for (let tries = 0; tries < normalized.length; tries++) {
      next = (next + step + normalized.length) % normalized.length;
      if (!normalized[next]!.disabled) break;
    }
    onChange(normalized[next]!.value);
    group.current?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  }

  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label={label}
      data-segmented
      className={cn(
        // One height for every segmented control (A8), and a taller touch target on phones.
        // From 640 px up the options must fit one row (an e2e test checks every set);
        // the wrap is only a guard so nothing is ever clipped.
        "relative isolate flex min-h-control w-fit max-w-full flex-wrap items-center gap-0.5 rounded-md bg-fill p-0.5 max-sm:min-h-touch",
        className,
      )}
    >
      <span
        ref={thumb}
        data-thumb
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-0 -z-10 rounded-sm bg-thumb opacity-0 shadow-lift transition-[translate,width] duration-dialog ease-slide"
      />
      {normalized.map((option, index) => {
        const on = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            disabled={option.disabled}
            title={option.title}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={cn(
              "relative inline-flex self-stretch flex-none items-center gap-1.5 rounded-sm font-medium whitespace-nowrap",
              // Stretch the hit area to a 44px touch target without changing the visual height.
              "after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-['']",
              "justify-center transition-colors duration-press disabled:cursor-not-allowed disabled:text-ink-3",
              size === "sm" ? "px-3 text-small" : "px-4 text-label",
              on ? "text-ink" : "text-ink hover:bg-fill",
              // Until the thumb is measured, the checked option carries its own fill.
              on && !ready && "bg-thumb shadow-lift",
            )}
          >
            {option.icon ? (
              <>
                <span aria-hidden="true" className="hidden glass:inline-flex">
                  {option.icon}
                </span>
                <span className="glass:sr-only">{option.label}</span>
              </>
            ) : (
              option.label
            )}
            {option.tag ? <span className="text-xs font-normal">{option.tag}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

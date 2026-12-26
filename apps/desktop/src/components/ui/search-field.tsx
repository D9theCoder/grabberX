"use client";

import type { KeyboardEvent, Ref } from "react";
import { SearchIcon } from "@/components/icons";
import { CLEAR_TINT } from "@/components/glass-tuning";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { useGlass, useHybrid, useShadcn } from "@/components/look-provider";
import { PaintedField, useInBar } from "@/components/ui/glass";
import { ShadcnSearch } from "@/components/ui/shadcn";
import { cn } from "@/lib/cn";

export interface SearchFieldProps {
  /** Accessible name; the box itself reads "Search". */
  label: string;
  value: string;
  onChange: (value: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  shortcut?: string;
  className?: string;
  ref?: Ref<HTMLInputElement>;
}

/** The box that narrows a list as you type. */
export function SearchField(props: SearchFieldProps) {
  const { label, value, onChange, onKeyDown, shortcut, className, ref } = props;
  const glass = useGlass();
  const hybrid = useHybrid();
  const bar = useInBar();
  if (useShadcn()) return <ShadcnSearch {...props} />;
  if (glass && !bar) {
    return (
      <PaintedField
        ref={ref}
        type="search"
        aria-label={label}
        aria-keyshortcuts={shortcut}
        placeholder="Search"
        clearLabel="Clear search"
        clearable
        start={<SearchIcon />}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        className={className}
      />
    );
  }
  if (glass) {
    return (
      <GlassInput
        ref={ref}
        type="search"
        aria-label={label}
        aria-keyshortcuts={shortcut}
        placeholder="Search"
        clearLabel="Clear search"
        // Clear glass: it frosts and bends the thumbnails that scroll under it.
        material="clear"
        // The kit's Liquid search field is frosted more than its other glass (0.74, 3.5 px); start where the rest does
        // (`CLEAR_TINT` and no blur), so the Glass settings shape it the same way as every other piece.
        tint={hybrid ? undefined : CLEAR_TINT}
        blur={hybrid ? undefined : 0}
        // The kit's field throws a wide shadow, made to stand alone on a form; beside buttons it reads as a smudge.
        optics={hybrid ? undefined : { shadow: 0.6, shadowSoftness: 1, shadowOffset: 0.5 }}
        start={<SearchIcon />}
        value={value}
        onValueChange={(next: string) => onChange(next)}
        onKeyDown={onKeyDown}
        // The kit has its own clear button.
        inputClassName="[&::-webkit-search-cancel-button]:hidden"
        className={className}
      />
    );
  }
  return (
    <div data-search className={cn("flex h-control items-center gap-1.5 rounded-md bg-fill px-2.5 focus-within:shadow-[0_0_0_3px_var(--color-focus)]", className)}>
      <SearchIcon className="size-3.5 flex-none text-ink-2" />
      <input
        ref={ref}
        type="search"
        aria-label={label}
        aria-keyshortcuts={shortcut}
        placeholder="Search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        className="h-full min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-ink-2"
      />
    </div>
  );
}

"use client";

import type { ButtonHTMLAttributes, ReactNode } from "react";
import { GlassButtonGroup, GlassButtonGroupItem } from "@/components/liquid-glass/glass-button-group";
import { useGlass, useShadcn } from "@/components/look-provider";
import { ShadcnToolbarButton } from "@/components/ui/shadcn";
import { cn } from "@/lib/cn";

export interface ToolbarProps {
  label: string;
  children: ReactNode;
  className?: string;
}

/** A row of icon buttons. Meant for the lightbox ground (`stage`), where controls use `on-stage`. */
export function Toolbar({ label, children, className }: ToolbarProps) {
  if (useGlass()) {
    // Of `glassGroup`s it only spaces them; of bare buttons it is their one body of glass.
    return (
      <GlassButtonGroup material="clear" size="lg" aria-label={label} className={className}>
        {children}
      </GlassButtonGroup>
    );
  }
  return (
    <div role="toolbar" aria-label={label} className={cn("flex items-center gap-1", className)}>
      {children}
    </div>
  );
}

/**
 * Buttons that share one body of clear glass. A function, not a component: a group of groups tells them apart by
 * their type, so what it is given has to be the kit's own element.
 */
export function glassGroup(glass: boolean, label: string, children: ReactNode, className?: string): ReactNode {
  if (!glass) return children;
  return (
    <GlassButtonGroup material="clear" size="lg" aria-label={label} className={className}>
      {children}
    </GlassButtonGroup>
  );
}

export interface ToolbarButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> {
  /** Accessible name and tooltip text. */
  label: string;
  pressed?: boolean;
}

/** In Liquid Glass it is one item of the group of glass around it (`glassGroup`). */
export function ToolbarButton({ label, pressed, className, children, type = "button", ...rest }: ToolbarButtonProps) {
  const glass = useGlass();
  if (useShadcn()) {
    return (
      <ShadcnToolbarButton label={label} pressed={pressed} type={type} className={className} {...rest}>
        {children}
      </ShadcnToolbarButton>
    );
  }
  if (glass) {
    return (
      <GlassButtonGroupItem aria-label={label} title={label} aria-pressed={pressed} type={type} className="aria-pressed:bg-white/25" {...rest}>
        {children}
      </GlassButtonGroupItem>
    );
  }
  return (
    <button
      type={type}
      aria-label={label}
      aria-pressed={pressed}
      {...rest}
      className={cn(
        "group relative inline-flex size-11 items-center justify-center rounded-md border border-transparent text-on-stage",
        "transition-colors duration-120 hover:bg-on-stage/15 disabled:cursor-not-allowed disabled:opacity-40",
        "[&_svg]:size-5 [&_svg]:flex-none",
        pressed && "border-on-stage/60 bg-on-stage/15",
        className,
      )}
    >
      {children}
      <span
        role="tooltip"
        className="pointer-events-none absolute top-full z-10 mt-1 hidden whitespace-nowrap rounded-sm border border-on-stage/30 bg-stage px-2 py-1 text-small text-on-stage group-hover:block group-focus-visible:block"
      >
        {label}
      </span>
    </button>
  );
}

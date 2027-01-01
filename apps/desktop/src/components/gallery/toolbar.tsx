"use client";

import type { ButtonHTMLAttributes, ReactNode } from "react";
import { GlassButtonGroup, GlassButtonGroupItem } from "@/components/liquid-glass/glass-button-group";
import { useClearTint, useGlass, useShadcn } from "@/components/look-provider";
import { ShadcnToolbarButton } from "@/components/ui/shadcn";
import { cn } from "@/lib/cn";

export interface ToolbarProps {
  label: string;
  children: ReactNode;
  className?: string;
}

/** A row of icon buttons. Meant for the lightbox ground (`stage`), where controls use `on-stage`. */
export function Toolbar({ label, children, className }: ToolbarProps) {
  const tint = useClearTint();
  if (useGlass()) {
    // Of `glassGroup`s it only spaces them; of bare buttons it is their one body of glass.
    return (
      <GlassButtonGroup material="clear" tint={tint} size="lg" aria-label={label} className={className}>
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
 * Draws buttons that share one body of clear glass. A function, not a component: a group of groups tells them apart by
 * their type, so what it is given has to be the kit's own element.
 */
export function useGlassGroup() {
  const glass = useGlass();
  const tint = useClearTint();
  return function glassGroup(label: string, children: ReactNode, className?: string): ReactNode {
    if (!glass) return children;
    return (
      <GlassButtonGroup material="clear" tint={tint} size="lg" aria-label={label} className={className}>
        {children}
      </GlassButtonGroup>
    );
  };
}

export interface ToolbarButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> {
  /** Accessible name and tooltip text. */
  label: string;
  pressed?: boolean;
  /** The key that does the same. The tooltip shows it; the name leaves it out. */
  shortcut?: string;
  /** Which side of the button its tooltip is on. `none` is for a button whose words are all it would say. */
  tip?: "top" | "bottom" | "none";
}

/** The first tooltip waits, so passing over the bar shows none; the ones after it come at once. */
const FIRST_TIP_MS = 400;
const TIPS_STAY_MS = 300;
let tipTimer = 0;

function tipsAfter(ms: number, on: boolean) {
  window.clearTimeout(tipTimer);
  tipTimer = window.setTimeout(() => document.documentElement.toggleAttribute("data-tips", on), ms);
}

/** In Liquid Glass it is one item of the group of glass around it (`glassGroup`). */
export function ToolbarButton({ label, pressed, shortcut, tip = "bottom", className, children, type = "button", ...rest }: ToolbarButtonProps) {
  const glass = useGlass();
  if (useShadcn()) {
    return (
      <ShadcnToolbarButton label={label} pressed={pressed} shortcut={shortcut} tip={tip} type={type} className={className} {...rest}>
        {children}
      </ShadcnToolbarButton>
    );
  }
  if (glass) {
    return (
      <GlassButtonGroupItem
        aria-label={label}
        aria-keyshortcuts={shortcut}
        title={tip === "none" ? undefined : shortcut ? `${label} (${shortcut})` : label}
        aria-pressed={pressed}
        type={type}
        // An icon's item is as wide as it is high, so one alone in its glass is a circle.
        className={cn("aria-pressed:bg-white/25", typeof children === "object" && "w-10 !px-0", className)}
        {...rest}
      >
        {children}
      </GlassButtonGroupItem>
    );
  }
  return (
    <button
      type={type}
      aria-label={label}
      aria-keyshortcuts={shortcut}
      aria-pressed={pressed}
      {...rest}
      onPointerEnter={(event) => {
        rest.onPointerEnter?.(event);
        tipsAfter(document.documentElement.hasAttribute("data-tips") ? 0 : FIRST_TIP_MS, true);
      }}
      onPointerLeave={(event) => {
        rest.onPointerLeave?.(event);
        tipsAfter(TIPS_STAY_MS, false);
      }}
      className={cn(
        "group relative inline-flex size-11 items-center justify-center rounded-md border border-transparent text-on-stage",
        "transition-colors duration-press hover:bg-on-stage/15 disabled:cursor-not-allowed disabled:opacity-40",
        "[&_svg]:size-5 [&_svg]:flex-none",
        pressed && "border-on-stage/60 bg-on-stage/15",
        className,
      )}
    >
      {children}
      {tip === "none" ? null : (
        <span
          role="tooltip"
          className={cn(
            "pointer-events-none absolute z-10 hidden whitespace-nowrap rounded-sm border border-on-stage/30 bg-stage px-2 py-1 text-small font-normal text-on-stage group-focus-visible:block group-aria-expanded:hidden! [html[data-tips]_&]:group-hover:block",
            tip === "top" ? "bottom-full mb-1" : "top-full mt-1",
          )}
        >
          {label}
          {shortcut ? <kbd className="ml-2 font-sans text-on-stage/60">{shortcut}</kbd> : null}
        </span>
      )}
    </button>
  );
}

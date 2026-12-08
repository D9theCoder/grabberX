import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/cn";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** primary: once per view. secondary: the alternative. plain: a link-like action. ghost: low weight. danger: Stop / Remove. */
  variant?: "primary" | "secondary" | "plain" | "ghost" | "danger";
  /** lg is the main action of a page that has little else on it. */
  size?: "lg" | "md" | "sm";
  /** Shows a spinner before the label and disables the button; width stays the same. */
  loading?: boolean;
}

const VARIANTS = {
  primary: "bg-primary text-on-primary hover:brightness-108",
  secondary: "bg-fill text-ink hover:bg-fill-2",
  plain: "bg-transparent text-accent hover:bg-fill",
  ghost: "bg-transparent text-ink hover:bg-fill",
  danger: "bg-transparent text-danger hover:bg-fill",
} as const;

const SIZES = {
  lg: "h-10 min-w-37.5 rounded-[10px] px-6 text-[15px]",
  md: "h-control rounded-md px-3.5 text-label",
  sm: "h-control-sm rounded-sm px-2.5 text-small",
} as const;

export function buttonClass(variant: keyof typeof VARIANTS = "secondary", size: keyof typeof SIZES = "md"): string {
  return cn(
    "inline-flex items-center justify-center gap-1.5 font-medium whitespace-nowrap select-none",
    "transition-[scale,background-color,filter,opacity] duration-140 ease-out active:scale-[0.97]",
    "[&_svg]:size-3.5 [&_svg]:flex-none",
    SIZES[size],
    VARIANTS[variant],
  );
}

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      {...rest}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        buttonClass(variant, size),
        loading
          ? "disabled:cursor-progress"
          : "disabled:cursor-not-allowed disabled:opacity-40 disabled:brightness-100 disabled:active:scale-100",
        className,
      )}
    >
      {loading ? <Spinner /> : null}
      {children}
    </button>
  );
}

export function Spinner() {
  return (
    <span
      aria-hidden="true"
      className="size-3 flex-none animate-[spin_800ms_linear_infinite] rounded-full border-[1.5px] border-current border-r-transparent"
    />
  );
}

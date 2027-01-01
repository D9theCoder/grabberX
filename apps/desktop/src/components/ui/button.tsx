import Link from "next/link";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { InLook } from "@/components/look-provider";
import { GlassKitButton, GlassKitDanger, GlassKitLink } from "@/components/ui/glass";
import { ShadcnButton, ShadcnLink } from "@/components/ui/shadcn";
import { cn } from "@/lib/cn";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** primary: once per view. secondary: the alternative. plain: a link-like action. ghost: low weight. danger: Stop / Remove. */
  variant?: "primary" | "secondary" | "plain" | "ghost" | "danger";
  /** lg is the main action of a page that has little else on it. */
  size?: "lg" | "md" | "sm";
  /** Covers the label with a spinner and disables the button; width stays the same. */
  loading?: boolean;
  /** In Liquid Glass the button is this icon, and its words name it. shadcn shows both, Classic the words alone. */
  icon?: ReactNode;
}

const VARIANTS = {
  primary: "bg-primary text-on-primary hover:brightness-108",
  secondary: "bg-fill text-ink hover:bg-fill-2",
  plain: "bg-transparent text-link hover:bg-fill",
  ghost: "bg-transparent text-ink hover:bg-fill",
  danger: "bg-transparent text-danger hover:bg-fill",
} as const;

const SIZES = {
  lg: "h-10 min-w-37.5 rounded-[10px] px-6 text-[15px]",
  md: "h-control rounded-md px-3.5 text-label",
  sm: "h-control-sm rounded-sm px-2.5 text-small",
} as const;

// Not for use elsewhere: it is Classic's look alone. A link that looks like a button is `LinkButton`.
function buttonClass(variant: keyof typeof VARIANTS, size: keyof typeof SIZES): string {
  return cn(
    "inline-flex items-center justify-center gap-1.5 font-medium whitespace-nowrap select-none",
    "transition-[scale,background-color,filter,opacity] duration-press ease-out active:scale-[0.97]",
    "[&_svg]:size-3.5 [&_svg]:flex-none",
    SIZES[size],
    VARIANTS[variant],
  );
}

export function Button(props: ButtonProps) {
  const classic = <ClassicButton {...props} />;
  const shadcn = <ShadcnButton {...props} />;
  // Buttons that read as text aren't glass either.
  if (props.variant === "danger") return <InLook classic={classic} glass={<GlassKitDanger {...props} plain={classic} />} shadcn={shadcn} />;
  if (props.variant === "plain" || props.variant === "ghost") return <InLook classic={classic} shadcn={shadcn} />;
  return <InLook classic={classic} glass={<GlassKitButton {...props} />} shadcn={shadcn} />;
}

/** A link to another page of the app, drawn as a secondary button. */
export function LinkButton({ href, children }: { href: string; children: string }) {
  const classic = (
    <Link href={href} data-button="secondary" className={buttonClass("secondary", "md")}>
      {children}
    </Link>
  );
  return (
    <InLook
      classic={classic}
      glass={
        <GlassKitLink href={href}>
          {children}
        </GlassKitLink>
      }
      shadcn={<ShadcnLink href={href}>{children}</ShadcnLink>}
    />
  );
}

function ClassicButton({
  variant = "secondary",
  size = "md",
  loading = false,
  className,
  children,
  disabled,
  type = "button",
  icon,
  ...rest
}: ButtonProps) {
  const content = icon ? (
    <>
      <span aria-hidden="true" className="hidden glass:inline-flex">
        {icon}
      </span>
      <span className="glass:sr-only">{children}</span>
    </>
  ) : (
    children
  );
  return (
    <button
      type={type}
      data-button={variant}
      data-tip={icon && typeof children === "string" ? children : undefined}
      {...rest}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        buttonClass(variant, size),
        loading
          ? "relative disabled:cursor-progress"
          : "disabled:cursor-not-allowed disabled:opacity-40 disabled:brightness-100 disabled:active:scale-100",
        className,
      )}
    >
      {loading ? (
        <>
          {/* Transparent, not hidden: it still names the button and still sizes it. */}
          <span className="inline-flex items-center gap-1.5 opacity-0">{content}</span>
          <Spinner className="absolute inset-0 m-auto" />
        </>
      ) : (
        content
      )}
    </button>
  );
}

/**
 * A label that changes ("Copy" to "Copied"). Every wording sits in one grid cell and only the current one shows, so the
 * control is always as wide as the longest and nothing beside it moves.
 */
export function SwapLabel({ children, others }: { children: string; others: readonly string[] }) {
  return (
    <span className="inline-grid justify-items-center">
      <span className="col-start-1 row-start-1">{children}</span>
      {others
        .filter((label) => label !== children)
        .map((label) => (
          <span key={label} aria-hidden="true" className="invisible col-start-1 row-start-1">
            {label}
          </span>
        ))}
    </span>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-3 flex-none animate-[spin_800ms_linear_infinite] rounded-full border-[1.5px] border-current border-r-transparent",
        className,
      )}
    />
  );
}

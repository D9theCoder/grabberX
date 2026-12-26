"use client";

import Link from "next/link";
import { BackIcon } from "@/components/icons";
import { buttonVariants } from "@/components/shadcn/button";
import { CLEAR_TINT } from "@/components/glass-tuning";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { useGlass, useShadcn } from "@/components/look-provider";
import { cn } from "@/lib/cn";

/** Back to a page: a word and a chevron, or in Liquid Glass a round button with the chevron alone. */
export function BackLink({ href, label, className }: { href: string; label: string; className?: string }) {
  const glass = useGlass();
  if (useShadcn()) {
    return (
      <Link href={href} className={cn(buttonVariants({ variant: "ghost" }), "-ml-2.5 self-start")}>
        <BackIcon data-icon="inline-start" />
        {label}
      </Link>
    );
  }
  if (glass) {
    return (
      <GlassButton asChild tint={CLEAR_TINT} className={cn("w-10 !px-0", className)}>
        <Link href={href} aria-label={label} title={label}>
          <BackIcon strokeWidth={2.25} />
        </Link>
      </GlassButton>
    );
  }
  return (
    <Link href={href} className={cn("flex items-center gap-0.5 text-link hover:underline", className)}>
      <BackIcon strokeWidth={2.25} className="size-3.5" />
      {label}
    </Link>
  );
}

export function BackToLibrary({ className }: { className?: string }) {
  return <BackLink href="/library" label="Library" className={className} />;
}

"use client";

import Link from "next/link";
import { BackIcon } from "@/components/icons";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { useGlass } from "@/components/look-provider";
import { cn } from "@/lib/cn";

/** Back to the library: a word and a chevron, or in Liquid Glass a round button with the chevron alone. */
export function BackToLibrary({ className }: { className?: string }) {
  if (useGlass()) {
    return (
      <GlassButton asChild className={cn("w-10 !px-0", className)}>
        <Link href="/library" aria-label="Library" title="Library">
          <BackIcon strokeWidth={2.25} />
        </Link>
      </GlassButton>
    );
  }
  return (
    <Link href="/library" className={cn("flex items-center gap-0.5 text-accent hover:underline", className)}>
      <BackIcon strokeWidth={2.25} className="size-3.5" />
      Library
    </Link>
  );
}

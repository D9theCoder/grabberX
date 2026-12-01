"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/** Library pages use the whole window; every other page keeps the centred column. */
export function isLibraryPath(pathname: string): boolean {
  return pathname === "/library" || pathname.startsWith("/library/");
}

export function PageFrame({ children }: { children: ReactNode }) {
  const wide = isLibraryPath(usePathname());
  // No overflow rule on either wrapper: the window stays the scroller, so sticky sidebar and toolbars work.
  return <div className={wide ? "w-full" : "mx-auto w-full max-w-[1120px] px-4 sm:px-8"}>{children}</div>;
}

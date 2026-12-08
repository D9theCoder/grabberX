"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/** Library pages use the whole window; every other desktop page starts at the same left edge, in a narrower column. */
export function isLibraryPath(pathname: string): boolean {
  return pathname === "/library" || pathname.startsWith("/library/");
}

export function PageFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  // The phone screens under /m set their own edges, and their photo grids run to them.
  const bare = isLibraryPath(pathname) || pathname === "/m" || pathname.startsWith("/m/");
  // No overflow rule on either wrapper: the window stays the scroller, so sticky sidebar and toolbars work.
  return <div className={bare ? "w-full" : "w-full max-w-[1168px] px-4 sm:px-6"}>{children}</div>;
}

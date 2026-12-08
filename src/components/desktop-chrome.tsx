"use client";

import { usePathname } from "next/navigation";
import { AppSidebar } from "@/components/app-sidebar";

/** The phone pages under /m have their own header; the desktop sidebar would also poll routes the gateway blocks. */
export function DesktopChrome() {
  const pathname = usePathname();
  // First run is one question on a blank page: there is nowhere else to go yet.
  if (pathname === "/welcome" || pathname === "/m" || pathname.startsWith("/m/")) return null;
  return <AppSidebar />;
}

"use client";

import { usePathname } from "next/navigation";
import { AppSidebar } from "@/components/app-sidebar";

export function DesktopChrome() {
  const pathname = usePathname();
  // First run is one question on a blank page: there is nowhere else to go yet.
  if (pathname === "/welcome") return null;
  return <AppSidebar />;
}

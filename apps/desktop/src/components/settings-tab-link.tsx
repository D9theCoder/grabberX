"use client";

import Link from "next/link";
import { createContext, use } from "react";
import type { ReactNode } from "react";
import type { SettingsTab } from "@/lib/settings-tabs";

/** Opens another tab of the Settings page the caller is on; null on any other page. */
export const SettingsTabContext = createContext<((tab: SettingsTab) => void) | null>(null);

/** A link to a tab of Settings. On the Settings page it only switches, so nothing typed or opened there is lost. */
export function SettingsTabLink({ tab, children }: { tab: SettingsTab; children: ReactNode }) {
  const show = use(SettingsTabContext);
  return (
    <Link
      href={`/settings?tab=${tab}`}
      onClick={(event) => {
        if (!show || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        show(tab);
        window.scrollTo({ top: 0 });
      }}
      className="text-small text-link hover:underline"
    >
      {children}
    </Link>
  );
}

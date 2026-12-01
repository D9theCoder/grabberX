"use client";

import Link from "next/link";
import { DownloadIcon, GridIcon, StarIcon } from "@/components/icons";
import { cn } from "@/lib/cn";

export type PhoneTab = "library" | "favorites" | "download";

const TABS = [
  { id: "library", label: "Library", href: "/m", Icon: GridIcon },
  { id: "favorites", label: "Favorites", href: "/m?view=favorites", Icon: StarIcon },
  { id: "download", label: "Download", href: "/m/download", Icon: DownloadIcon },
] as const;

/** Room the fixed bar takes at the bottom of a page that shows it. */
export const TAB_BAR_SPACE = "pb-[calc(env(safe-area-inset-bottom)+4.5rem)]";

/**
 * The offline view passes `onSelect`: the tabs switch what it shows instead of loading a page the PC would
 * have to serve, and Download is left out.
 */
export function PhoneTabs({ current, onSelect }: { current: PhoneTab; onSelect?: (tab: PhoneTab) => void }) {
  const tabs = onSelect ? TABS.filter((tab) => tab.id !== "download") : TABS;
  return (
    <nav
      aria-label="Main"
      className={cn(
        "fixed inset-x-0 bottom-0 z-30 grid border-t border-line bg-paper pb-[env(safe-area-inset-bottom)]",
        onSelect ? "grid-cols-2" : "grid-cols-3",
      )}
    >
      {tabs.map(({ id, label, href, Icon }) => {
        const on = id === current;
        const className = cn(
          "flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] leading-3.5",
          on ? "font-bold text-ink" : "font-medium text-ink-2",
        );
        const content = (
          <>
            <Icon className="size-6" strokeWidth={on ? 2.4 : 1.75} />
            {label}
          </>
        );
        return onSelect ? (
          <button key={id} type="button" aria-current={on ? "page" : undefined} onClick={() => onSelect(id)} className={className}>
            {content}
          </button>
        ) : (
          <Link key={id} href={href} aria-current={on ? "page" : undefined} className={className}>
            {content}
          </Link>
        );
      })}
    </nav>
  );
}

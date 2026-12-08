"use client";

import Link from "next/link";
import { ClockIcon, DownloadCircleIcon, PhotosIcon, StarIcon } from "@/components/icons";
import { cn } from "@/lib/cn";

export type PhoneTab = "library" | "favorites" | "download" | "history";

const TABS = [
  { id: "library", label: "Library", href: "/m", Icon: PhotosIcon },
  { id: "favorites", label: "Favorites", href: "/m?view=favorites", Icon: StarIcon },
  { id: "download", label: "Download", href: "/m/download", Icon: DownloadCircleIcon },
  { id: "history", label: "History", href: "/m/history", Icon: ClockIcon },
] as const;

/** Room the fixed bar takes at the bottom of a page that shows it. */
export const TAB_BAR_SPACE = "pb-[calc(env(safe-area-inset-bottom)+4.5rem)]";

/**
 * The offline view passes `onSelect`: the tabs switch what it shows instead of loading a page the PC would
 * have to serve, and Download and History, which need the PC, are left out.
 */
export function PhoneTabs({
  current,
  onSelect,
  hidden = false,
}: {
  current: PhoneTab;
  onSelect?: (tab: PhoneTab) => void;
  /** Slides the bar off the bottom edge, as while another bar takes its place. */
  hidden?: boolean;
}) {
  const tabs = onSelect ? TABS.filter((tab) => tab.id === "library" || tab.id === "favorites") : TABS;
  return (
    <nav
      aria-label="Main"
      aria-hidden={hidden || undefined}
      inert={hidden}
      className={cn(
        "fixed inset-x-0 bottom-0 z-30 grid border-t border-line bg-paper pb-[env(safe-area-inset-bottom)] transition-transform duration-250 ease-out",
        onSelect ? "grid-cols-2" : "grid-cols-4",
        hidden && "translate-y-full",
      )}
    >
      {tabs.map(({ id, label, href, Icon }) => {
        const on = id === current;
        const className = cn(
          "flex min-h-14 flex-col items-center justify-center gap-0.5 text-[10.5px] leading-3.5 font-medium transition-opacity duration-120 active:opacity-50",
          on ? "text-accent" : "text-ink-2",
        );
        const content = (
          <>
            <Icon className="size-6" />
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

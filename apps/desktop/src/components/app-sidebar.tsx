"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { DownloadCircleIcon, ClockIcon, ExternalIcon, MoonIcon, PhotosIcon, SlidersIcon, SunIcon } from "@/components/icons";
import { RefreshButton } from "@/components/refresh-button";
import { TaskBubble } from "@/components/task-bubble";
import { cn } from "@/lib/cn";
import { useTheme } from "@/lib/appearance";

const RELEASES_URL = "https://github.com/D9theCoder/grabberX/releases/latest";

const LINKS = [
  { href: "/", label: "Download", Icon: DownloadCircleIcon },
  { href: "/library", label: "Library", Icon: PhotosIcon },
  { href: "/history", label: "History", Icon: ClockIcon },
  { href: "/settings", label: "Settings", Icon: SlidersIcon },
] as const;

function isActive(pathname: string, href: string) {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

function ThemeToggle() {
  const { theme, choose } = useTheme();
  const dark = theme === "dark";
  const label = dark ? "Switch to light mode" : "Switch to dark mode";
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => choose(dark ? "light" : "dark")}
      className="flex size-7 flex-none items-center justify-center rounded-sm text-ink-2 transition-[scale,background-color] duration-140 ease-out hover:bg-fill hover:text-ink active:scale-[0.97]"
    >
      {dark ? <SunIcon className="size-4" /> : <MoonIcon className="size-4" />}
    </button>
  );
}

/**
 * The app's navigation: a column beside the page, or one row above it in a window too narrow for a column.
 * One element for both, so the task list and the F5 handler exist once.
 */
export function AppSidebar() {
  const pathname = usePathname();
  const [inBrowser, setInBrowser] = useState(false);
  // Checked after mount so the server render and hydration match; the desktop app is already the download.
  useEffect(() => setInBrowser(window.gatherShell === undefined), []);

  return (
    <nav
      aria-label="Main"
      data-sidebar
      className={cn(
        "z-30 flex flex-none flex-wrap items-center gap-x-1 gap-y-1 border-b border-line bg-side px-2 py-1.5",
        "md:sticky md:top-0 md:h-dvh md:w-sidebar md:flex-col md:flex-nowrap md:items-stretch md:gap-px md:border-r md:border-b-0 md:px-2.5 md:pt-4 md:pb-3",
      )}
    >
      <div className="flex items-center gap-1 max-md:contents md:justify-between md:pr-0 md:pb-3 md:pl-2.25">
        <Link href="/" className="text-[15px] font-semibold tracking-[-0.01em] max-md:hidden">
          grabberX
        </Link>
        <RefreshButton className="max-md:order-3" />
      </div>
      {LINKS.map(({ href, label, Icon }) => {
        const active = isActive(pathname, href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex h-8 items-center gap-2.25 rounded-sm px-2.25 text-[13.5px] max-md:px-2",
              active ? "bg-fill-2 font-medium" : "hover:bg-fill",
              href === "/settings" && "md:order-last",
            )}
          >
            <Icon className="size-4.25 flex-none text-accent" />
            {/* The names are dropped in a very narrow window, where four icons are all that fit. */}
            <span data-text={label} className="reserve-bold max-[480px]:sr-only">
              {label}
            </span>
          </Link>
        );
      })}
      <div className="flex items-center gap-1 max-md:order-2 max-md:ml-auto md:mt-auto md:mb-1 md:flex-col md:items-stretch">
        <TaskBubble />
        {inBrowser ? (
          <a
            href={RELEASES_URL}
            target="_blank"
            rel="noreferrer"
            className="flex h-7 items-center gap-2.25 rounded-sm px-2.25 text-small text-ink-2 hover:bg-fill hover:text-ink max-md:hidden"
          >
            <ExternalIcon className="size-4 flex-none" />
            Get the desktop app
          </a>
        ) : null}
        <div className="flex md:px-0.5">
          <ThemeToggle />
        </div>
      </div>
    </nav>
  );
}

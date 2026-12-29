"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { DownloadCircleIcon, ClockIcon, ExternalIcon, MoonIcon, PhotosIcon, SlidersIcon, SparkleIcon, StarIcon, SunIcon } from "@/components/icons";
import { RefreshButton } from "@/components/refresh-button";
import { TaskBubble } from "@/components/task-bubble";
import { UpdatesMenu } from "@/components/updates-menu";
import { useShadcn } from "@/components/look-provider";
import { Button } from "@/components/shadcn/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from "@/components/shadcn/sidebar";
import { cn } from "@/lib/cn";
import { useTheme } from "@/lib/appearance";

const RELEASES_URL = "https://github.com/D9theCoder/grabberX/releases/latest";

const LINKS = [
  { href: "/", label: "Download", Icon: DownloadCircleIcon },
  { href: "/library", label: "Library", Icon: PhotosIcon },
  { href: "/new", label: "New", Icon: SparkleIcon },
  { href: "/favorites", label: "Favorites", Icon: StarIcon },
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
  const shadcn = useShadcn();
  if (shadcn) {
    return (
      <Button variant="ghost" size="icon-sm" aria-label={label} title={label} onClick={() => choose(dark ? "light" : "dark")}>
        {dark ? <SunIcon /> : <MoonIcon />}
      </Button>
    );
  }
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
  if (useShadcn()) return <ShadcnSidebar pathname={pathname} inBrowser={inBrowser} />;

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
            <Icon className="size-4.25 flex-none text-link" />
            {/* The names are dropped in a very narrow window, where the icons are all that fit. */}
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
        {/* Theme first, then Updates as an icon; the row is what the Updates panel hangs from. */}
        <div className="relative flex items-center gap-1 md:px-0.5">
          <ThemeToggle />
          <UpdatesMenu />
        </div>
      </div>
    </nav>
  );
}

/** The same navigation from shadcn's sidebar parts: a column, or in a narrow window one row above the page. */
function ShadcnSidebar({ pathname, inBrowser }: { pathname: string; inBrowser: boolean }) {
  return (
    <SidebarProvider className="min-h-0 w-full flex-none md:sticky md:top-0 md:z-30 md:h-dvh md:w-sidebar">
      <Sidebar collapsible="none" role="navigation" aria-label="Main" className="h-auto w-full border-b max-md:flex-row max-md:items-center md:h-full md:border-r md:border-b-0">
        <SidebarHeader className="flex-row items-center justify-between py-3 pr-2 pl-4 max-md:order-last max-md:py-2">
          <Link href="/" className="text-base font-semibold tracking-tight max-md:hidden">
            grabberX
          </Link>
          <RefreshButton />
        </SidebarHeader>
        <SidebarContent className="max-md:overflow-visible">
          <SidebarGroup className="max-md:py-1.5 md:h-full">
            <SidebarGroupContent className="md:h-full">
              <SidebarMenu className="max-md:flex-row md:h-full">
                {LINKS.map(({ href, label, Icon }) => {
                  const active = isActive(pathname, href);
                  return (
                    <SidebarMenuItem key={href} className={href === "/settings" ? "md:mt-auto" : undefined}>
                      <SidebarMenuButton isActive={active} render={<Link href={href} aria-current={active ? "page" : undefined} />}>
                        <Icon />
                        <span className="max-[560px]:sr-only">{label}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter className="gap-1 max-md:order-last max-md:flex-row md:border-t">
          <TaskBubble />
          {inBrowser ? (
            <SidebarMenuButton size="sm" className="max-md:hidden" render={<a href={RELEASES_URL} target="_blank" rel="noreferrer" />}>
              <ExternalIcon />
              <span>Get the desktop app</span>
            </SidebarMenuButton>
          ) : null}
          <div className="relative flex items-center gap-1">
            <ThemeToggle />
            <UpdatesMenu />
          </div>
        </SidebarFooter>
      </Sidebar>
    </SidebarProvider>
  );
}

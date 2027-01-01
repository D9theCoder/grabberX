"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { DownloadCircleIcon, ClockIcon, ExternalIcon, MoonIcon, PhotosIcon, SlidersIcon, SparkleIcon, StarIcon, SunIcon } from "@/components/icons";
import { RefreshButton } from "@/components/refresh-button";
import { UpdatesMenu } from "@/components/updates-menu";
import { useShadcn } from "@/components/look-provider";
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

/** A small row at the foot of the column. In a narrow window only its icon is left. */
const FOOT_ROW = "flex h-7 items-center gap-2.25 rounded-sm px-2.25 text-small text-ink-2 transition-colors duration-press hover:bg-fill hover:text-ink";

function ThemeToggle() {
  const { theme, choose } = useTheme();
  const dark = theme === "dark";
  const label = dark ? "Switch to light mode" : "Switch to dark mode";
  const word = dark ? "Light mode" : "Dark mode";
  const press = () => choose(dark ? "light" : "dark");
  const shadcn = useShadcn();
  if (shadcn) {
    return (
      <SidebarMenuButton size="sm" type="button" aria-label={label} title={label} onClick={press} className="max-md:w-auto">
        {dark ? <SunIcon /> : <MoonIcon />}
        <span className="max-md:sr-only">{word}</span>
      </SidebarMenuButton>
    );
  }
  return (
    <button type="button" aria-label={label} title={label} onClick={press} className={FOOT_ROW}>
      {dark ? <SunIcon className="size-4 flex-none" /> : <MoonIcon className="size-4 flex-none" />}
      <span className="max-md:sr-only">{word}</span>
    </button>
  );
}

/**
 * The app's navigation: a column beside the page, or one row above it in a window too narrow for a column.
 * One element for both, so the Updates panel and the F5 handler exist once.
 */
export function AppSidebar() {
  const pathname = usePathname();
  const [inBrowser, setInBrowser] = useState(false);
  // Checked after mount so the server render and hydration match; the desktop app is already the download.
  useEffect(() => setInBrowser(window.gatherShell === undefined), []);
  if (useShadcn()) return <ShadcnSidebar pathname={pathname} inBrowser={inBrowser} />;

  const link = ({ href, label, Icon }: (typeof LINKS)[number]) => {
    const active = isActive(pathname, href);
    return (
      <Link
        key={href}
        href={href}
        aria-current={active ? "page" : undefined}
        title={label}
        className={cn(
          "flex h-8 items-center gap-2.25 rounded-sm px-2.25 text-[13.5px] max-md:px-2",
          active ? "bg-fill-2 font-medium" : "hover:bg-fill",
          href === "/settings" && "md:order-last",
        )}
      >
        <Icon className={cn("size-4.25 flex-none", active ? "text-link" : "text-ink-2")} />
        {/* In a narrow window only the open page keeps its name, so the row never wraps. */}
        <span data-text={label} className={cn("reserve-bold", !active && "max-md:sr-only")}>
          {label}
        </span>
      </Link>
    );
  };

  return (
    <nav
      aria-label="Main"
      data-sidebar
      className={cn(
        "z-30 flex flex-none flex-wrap items-center gap-x-1 gap-y-1 border-b border-line bg-side px-2 py-1.5 max-md:relative",
        "md:sticky md:top-0 md:h-dvh md:w-sidebar md:flex-col md:flex-nowrap md:items-stretch md:gap-px md:border-r md:border-b-0 md:px-2.5 md:pt-4 md:pb-3",
      )}
    >
      <div className="flex items-center justify-between max-md:contents md:pb-3 md:pl-2.25">
        <Link href="/" className="text-[15px] font-semibold tracking-[-0.01em] max-md:hidden">
          grabberX
        </Link>
        <RefreshButton className="max-md:order-2 max-md:ml-auto" />
      </div>
      {LINKS.slice(0, -1).map(link)}
      {/* Apart from the pages: it opens a panel beside them. */}
      <UpdatesMenu className="md:mt-4" />
      {LINKS.slice(-1).map(link)}
      <div className="flex items-center gap-1 max-md:order-2 md:mt-auto md:mb-1 md:flex-col md:items-stretch md:gap-px">
        {inBrowser ? (
          <a
            href={RELEASES_URL}
            target="_blank"
            rel="noreferrer"
            className={cn(FOOT_ROW, "max-md:hidden")}
          >
            <ExternalIcon className="size-4 flex-none" />
            Get the desktop app
          </a>
        ) : null}
        <ThemeToggle />
      </div>
    </nav>
  );
}

/** The same navigation from shadcn's sidebar parts: a column, or in a narrow window one row above the page. */
function ShadcnSidebar({ pathname, inBrowser }: { pathname: string; inBrowser: boolean }) {
  const link = ({ href, label, Icon }: (typeof LINKS)[number]) => {
    const active = isActive(pathname, href);
    return (
      <SidebarMenuItem key={href} className={href === "/settings" ? "md:mt-auto" : undefined}>
        <SidebarMenuButton isActive={active} render={<Link href={href} title={label} aria-current={active ? "page" : undefined} />}>
          <Icon />
          <span className={active ? undefined : "max-md:sr-only"}>{label}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  };
  return (
    <SidebarProvider className="min-h-0 w-full flex-none md:sticky md:top-0 md:z-30 md:h-dvh md:w-sidebar">
      <Sidebar collapsible="none" role="navigation" aria-label="Main" className="h-auto w-full border-b max-md:flex-row max-md:items-center md:h-full md:border-r md:border-b-0">
        <SidebarHeader className="flex-row items-center justify-between py-3 pr-2 pl-4 max-md:order-last max-md:px-0 max-md:py-2">
          <Link href="/" className="text-base font-semibold tracking-tight max-md:hidden">
            grabberX
          </Link>
          <RefreshButton />
        </SidebarHeader>
        {/* Not cut off: the Updates panel hangs out of its row. */}
        <SidebarContent className="overflow-visible">
          <SidebarGroup className="max-md:py-1.5 md:h-full">
            <SidebarGroupContent className="md:h-full">
              <SidebarMenu className="max-md:flex-row md:h-full">
                {LINKS.slice(0, -1).map(link)}
                {/* Apart from the pages: it opens a panel beside them. */}
                <SidebarMenuItem className="md:mt-4">
                  <UpdatesMenu />
                </SidebarMenuItem>
                {LINKS.slice(-1).map(link)}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter className="gap-1 max-md:order-last max-md:flex-row md:border-t">
          {inBrowser ? (
            <SidebarMenuButton size="sm" className="max-md:hidden" render={<a href={RELEASES_URL} target="_blank" rel="noreferrer" />}>
              <ExternalIcon />
              <span>Get the desktop app</span>
            </SidebarMenuButton>
          ) : null}
          <ThemeToggle />
        </SidebarFooter>
      </Sidebar>
    </SidebarProvider>
  );
}

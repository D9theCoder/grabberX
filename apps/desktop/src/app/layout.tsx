import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { cookies } from "next/headers";
import { ContextMenuRoot } from "@/components/context-menu";
import { DesktopChrome } from "@/components/desktop-chrome";
import { FolderUndo } from "@/components/library/folder-undo";
import { LinkCatcher } from "@/components/link-catcher";
import { LookProvider } from "@/components/look-provider";
import { PageFrame } from "@/components/page-frame";
import { QuickJump } from "@/components/quick-jump";
import { GLASS_COOKIE, parseGlassSettings } from "@grabberx/shared/lib/glass-settings";
import { LOOK_INIT_SCRIPT, THEME_INIT_SCRIPT } from "@/lib/appearance";
import { LOOK_COOKIE, parseLook } from "@/lib/look-cookie";
import "./globals.css";

const ui = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  axes: ["opsz"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "grabberX",
  description: "Download and browse photos and videos from X and other sites on your PC.",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const saved = await cookies();
  const look = parseLook(saved.get(LOOK_COOKIE)?.value);
  const glass = parseGlassSettings(saved.get(GLASS_COOKIE)?.value);
  return (
    // The head script sets data-theme, color-scheme and data-look on <html> before React hydrates.
    <html lang="en" className={ui.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        {/* Its own tag: a string from a "use client" file is a reference on the server and can't be joined to another. */}
        <script dangerouslySetInnerHTML={{ __html: LOOK_INIT_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-paper text-ink">
        <LookProvider initial={look} initialGlass={glass}>
          <ContextMenuRoot>
            {/* The window stays the scroller, so the sidebar and the gallery's toolbars can stick to it. */}
            <div className="md:flex md:items-start">
              <DesktopChrome />
              <PageFrame>{children}</PageFrame>
            </div>
            <FolderUndo />
            <QuickJump />
            <LinkCatcher />
          </ContextMenuRoot>
        </LookProvider>
      </body>
    </html>
  );
}

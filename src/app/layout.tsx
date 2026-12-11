import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { ContextMenuRoot } from "@/components/context-menu";
import { DesktopChrome } from "@/components/desktop-chrome";
import { PageFrame } from "@/components/page-frame";
import { LOOK_INIT_SCRIPT } from "@/lib/look";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import "./globals.css";

const ui = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  axes: ["opsz"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "grabberX",
  description: "A local front end for gallery-dl.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // The head script sets data-theme, color-scheme and data-look on <html> before React hydrates.
    <html lang="en" className={ui.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        {/* Its own tag: a string from a "use client" file is a reference on the server and can't be joined to another. */}
        <script dangerouslySetInnerHTML={{ __html: LOOK_INIT_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-paper text-ink">
        <ContextMenuRoot>
          {/* The window stays the scroller, so the sidebar and the gallery's toolbars can stick to it. */}
          <div className="md:flex md:items-start">
            <DesktopChrome />
            <PageFrame>{children}</PageFrame>
          </div>
        </ContextMenuRoot>
      </body>
    </html>
  );
}

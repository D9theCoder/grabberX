import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { ContextMenuRoot } from "@/components/context-menu";
import { DesktopChrome } from "@/components/desktop-chrome";
import { PageFrame } from "@/components/page-frame";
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
    // The theme script sets data-theme and color-scheme on <html> before React hydrates.
    <html lang="en" className={ui.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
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

"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { FloatingPanel } from "@/components/ui/glass";
import { DOWNLOAD_LINK_EVENT, linkIn } from "@/lib/account-input";

const EDITABLE = "input, textarea, select, [contenteditable='true']";
const isLink = (data: DataTransfer | null) => data !== null && data.types.includes("text/uri-list") && !data.types.includes("Files");

/** A link pasted on any page, or dropped on it from another program, fills in the Download form. It never starts by itself. */
export function LinkCatcher() {
  const pathname = usePathname();
  const router = useRouter();
  const [over, setOver] = useState(false);
  const off = pathname === "/welcome";

  useEffect(() => {
    if (off) return;
    const take = (url: string) => {
      if (pathname === "/") window.dispatchEvent(new CustomEvent(DOWNLOAD_LINK_EVENT, { detail: url }));
      else router.push(`/?link=${encodeURIComponent(url)}`);
    };
    const busy = () => document.querySelector("[role='dialog'], [role='alertdialog']") !== null;

    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || (event.target as Element | null)?.closest?.(EDITABLE) || busy()) return;
      const url = linkIn(event.clipboardData?.getData("text/plain") ?? "");
      if (!url) return;
      event.preventDefault();
      take(url);
    };

    // A cover dragged by accident is a link of the app's own.
    let own = false;
    const onStart = () => void (own = true);
    const onEnd = () => {
      own = false;
      setOver(false);
    };
    const wanted = (event: DragEvent) => !own && !event.defaultPrevented && isLink(event.dataTransfer) && !(event.target as Element | null)?.closest?.(EDITABLE) && !busy();
    const onOver = (event: DragEvent) => {
      const ok = wanted(event);
      setOver(ok);
      if (!ok) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = "copy";
    };
    const onLeave = (event: DragEvent) => {
      if (event.relatedTarget === null) setOver(false);
    };
    const onDrop = (event: DragEvent) => {
      setOver(false);
      if (!wanted(event)) return;
      // Without this the window would open the link itself.
      event.preventDefault();
      const url = linkIn(event.dataTransfer!.getData("text/uri-list").split(/\r?\n/).find((line) => line && !line.startsWith("#")) ?? "");
      if (url) take(url);
    };
    window.addEventListener("paste", onPaste);
    window.addEventListener("dragstart", onStart);
    window.addEventListener("dragend", onEnd);
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("dragstart", onStart);
      window.removeEventListener("dragend", onEnd);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [off, pathname, router]);

  if (!over) return null;
  return (
    <FloatingPanel role="status" className="pointer-events-none fixed bottom-5 left-1/2 z-[57] -translate-x-1/2 px-4 py-2.5 text-small" plain="rounded-[12px] bg-surface text-ink shadow-float">
      Drop the link to fill in the Download form
    </FloatingPanel>
  );
}

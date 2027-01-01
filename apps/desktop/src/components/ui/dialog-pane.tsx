"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Dialog } from "@base-ui/react/dialog";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

const WIDTHS = { alert: "w-[min(300px,calc(100vw-32px))]", form: "w-[min(400px,calc(100vw-32px))]", wide: "w-[min(480px,calc(100vw-32px))]" };

/** The way in and out of every dialog of the app, in any look. */
export const DIALOG_MOTION =
  "transition-[scale,opacity] duration-dialog ease-out data-starting-style:scale-[0.97] data-starting-style:opacity-0 data-ending-style:scale-[0.97] data-ending-style:opacity-0 data-ending-style:duration-exit";

/** Classic's dialog: the page dimmed, and a pane in the middle of it. An alert doesn't close from a click beside it. */
export function DialogPane({
  open,
  onClose,
  title,
  bar,
  alert = false,
  width = "form",
  listScrolls = false,
  still = false,
  dark = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Stands beside the title. */
  bar?: ReactNode;
  alert?: boolean;
  width?: keyof typeof WIDTHS;
  /** Only the list in it scrolls. */
  listScrolls?: boolean;
  /** Opened from the keyboard, many times a day: it is simply there. */
  still?: boolean;
  /** Over the viewer, which is dark in both themes. */
  dark?: boolean;
  children: ReactNode;
}) {
  const Parts = alert ? (AlertDialog as unknown as typeof Dialog) : Dialog;
  return (
    <Parts.Root
      open={open}
      onOpenChange={(next: boolean) => {
        if (!next) onClose();
      }}
    >
      <Parts.Portal>
        <Parts.Backdrop
          data-scrim
          className={cn("fixed inset-0 z-[55]", dark ? "bg-black/60" : "bg-black/25", !still && "transition-opacity duration-dialog ease-out data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-exit")}
        />
        <Parts.Popup
          data-theme={dark ? "dark" : undefined}
          className={cn(
            "fixed top-1/2 left-1/2 z-[56] max-h-[calc(100dvh-32px)] -translate-1/2 rounded-[14px] bg-surface text-ink shadow-float outline-none",
            WIDTHS[width],
            alert ? "px-4.5 pt-5.5 pb-4 text-center" : "p-5",
            listScrolls ? "flex flex-col" : "overflow-y-auto",
            !still && DIALOG_MOTION,
          )}
        >
          {alert ? (
            <Parts.Title className="m-0 mb-1.5 text-[14px] leading-5 font-semibold break-words">{title}</Parts.Title>
          ) : (
            <div className="mb-3 flex items-center justify-between gap-3">
              <Parts.Title className="m-0 min-w-0 text-title break-words">{title}</Parts.Title>
              {bar}
            </div>
          )}
          {children}
        </Parts.Popup>
      </Parts.Portal>
    </Parts.Root>
  );
}

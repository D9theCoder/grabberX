"use client";

import { Dialog } from "@base-ui/react/dialog";
import { useState } from "react";
import type { ReactNode } from "react";
import { GlassDialogTitle } from "@/components/liquid-glass/glass-dialog";
import { useGlass, useShadcn } from "@/components/look-provider";
import { DialogFooter } from "@/components/shadcn/dialog";
import { Button } from "@/components/ui/button";
import { GlassPane, PaneDialog } from "@/components/ui/glass";
import { ShadcnDialog } from "@/components/ui/shadcn";
import { cn } from "@/lib/cn";

/** Cancel and the one action of a form in a `LookDialog`, placed as the look places them. */
export function DialogActions({ confirm, busy, disabled = false, onCancel }: { confirm: string; busy: boolean; disabled?: boolean; onCancel: () => void }) {
  const shadcn = useShadcn();
  const buttons = (
    <>
      <Button disabled={busy} onClick={onCancel}>
        Cancel
      </Button>
      <Button type="submit" variant="primary" loading={busy} disabled={disabled} className="tabular-nums">
        {confirm}
      </Button>
    </>
  );
  return shadcn ? <DialogFooter>{buttons}</DialogFooter> : <div className="flex justify-end gap-2">{buttons}</div>;
}

/**
 * A small dialog in the current look: shadcn's, the glass kit's, or the Classic sheet the Rename dialog uses.
 * `title` is kept while the dialog fades out, so it never empties on the way.
 */
export function LookDialog({
  open,
  title,
  wide,
  listScrolls,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  /** Room for a grid of pictures. */
  wide?: boolean;
  /** Only the list in it scrolls, so its buttons stay in sight and it never has two scrollbars. */
  listScrolls?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const [shownTitle, setShownTitle] = useState(title);
  if (open && title !== shownTitle) setShownTitle(title);
  const glass = useGlass();
  const shadcn = useShadcn();

  if (shadcn) {
    return (
      <ShadcnDialog open={open} title={shownTitle} wide={wide} listScrolls={listScrolls} onClose={onClose}>
        {children}
      </ShadcnDialog>
    );
  }
  if (glass) {
    return (
      <PaneDialog open={open} onClose={onClose} width={wide ? "wide" : "form"} listScrolls={listScrolls}>
        <GlassDialogTitle className="break-words">{shownTitle}</GlassDialogTitle>
        <GlassPane>{children}</GlassPane>
      </PaneDialog>
    );
  }
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop data-scrim className="fixed inset-0 z-[55] bg-black/25 transition-opacity duration-180 data-starting-style:opacity-0 data-ending-style:opacity-0" />
        <Dialog.Popup className={cn(
            wide ? "w-[min(480px,calc(100vw-32px))]" : "w-[min(400px,calc(100vw-32px))]",
            listScrolls ? "flex flex-col" : "overflow-y-auto",
            "fixed top-1/2 left-1/2 z-[56] max-h-[calc(100dvh-32px)] -translate-1/2 rounded-[14px] bg-surface p-5 text-ink shadow-float outline-none transition-[scale,opacity] duration-240 ease-out data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-140",
          )}>
          <Dialog.Title className="m-0 mb-3 text-title break-words">{shownTitle}</Dialog.Title>
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

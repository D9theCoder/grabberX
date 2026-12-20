"use client";

import { Dialog } from "@base-ui/react/dialog";
import { useState } from "react";
import type { ReactNode } from "react";
import { GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogFooter, GlassDialogTitle } from "@/components/liquid-glass/glass-dialog";
import { useGlass, useShadcn } from "@/components/look-provider";
import { DialogFooter } from "@/components/shadcn/dialog";
import { Button, Spinner } from "@/components/ui/button";
import { GlassPane } from "@/components/ui/glass";
import { ShadcnDialog } from "@/components/ui/shadcn";
import { cn } from "@/lib/cn";

/** Cancel and the one action of a form in a `LookDialog`, placed as the look places them. */
export function DialogActions({ confirm, busy, disabled = false, onCancel }: { confirm: string; busy: boolean; disabled?: boolean; onCancel: () => void }) {
  const glass = useGlass();
  const shadcn = useShadcn();
  if (glass) {
    return (
      <GlassDialogFooter>
        <GlassDialogClose disabled={busy}>Cancel</GlassDialogClose>
        <GlassDialogClose variant="solid" type="submit" disabled={busy || disabled} aria-busy={busy || undefined} className="tabular-nums">
          {busy ? <Spinner /> : null}
          {confirm}
        </GlassDialogClose>
      </GlassDialogFooter>
    );
  }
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
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  /** Room for a grid of pictures. */
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const [shownTitle, setShownTitle] = useState(title);
  if (open && title !== shownTitle) setShownTitle(title);
  const glass = useGlass();
  const shadcn = useShadcn();

  if (shadcn) {
    return (
      <ShadcnDialog open={open} title={shownTitle} wide={wide} onClose={onClose}>
        {children}
      </ShadcnDialog>
    );
  }
  if (glass) {
    return (
      <GlassDialog
        open={open}
        onOpenChange={(next: boolean) => {
          if (!next) onClose();
        }}
      >
        <GlassDialogContent className={wide ? "w-[min(32rem,calc(100%-2rem))]!" : undefined}>
          <GlassDialogTitle className="break-words">{shownTitle}</GlassDialogTitle>
          <GlassPane>{children}</GlassPane>
        </GlassDialogContent>
      </GlassDialog>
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
            "fixed top-1/2 left-1/2 z-[56] max-h-[calc(100dvh-32px)] -translate-1/2 overflow-y-auto rounded-[14px] bg-surface p-5 text-ink shadow-float outline-none transition-[scale,opacity] duration-240 ease-out data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-140",
          )}>
          <Dialog.Title className="m-0 mb-3 text-title break-words">{shownTitle}</Dialog.Title>
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

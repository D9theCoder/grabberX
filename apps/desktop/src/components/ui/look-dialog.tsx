"use client";

import { useState } from "react";
import type { ReactNode } from "react";
import { GlassDialogTitle } from "@/components/liquid-glass/glass-dialog";
import { useGlass, useShadcn } from "@/components/look-provider";
import { DialogFooter } from "@/components/shadcn/dialog";
import { Button } from "@/components/ui/button";
import { DialogPane } from "@/components/ui/dialog-pane";
import { GlassPane, PaneDialog } from "@/components/ui/glass";
import { ShadcnDialog } from "@/components/ui/shadcn";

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
 * A small dialog in the current look: shadcn's, the glass kit's, or Classic's pane.
 * `title` is kept while the dialog fades out, so it never empties on the way.
 */
export function LookDialog({
  open,
  title,
  wide,
  listScrolls,
  still,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  /** Room for a grid of pictures. */
  wide?: boolean;
  /** Only the list in it scrolls, so its buttons stay in sight and it never has two scrollbars. */
  listScrolls?: boolean;
  /** Opened from the keyboard, many times a day: it is simply there. */
  still?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const [shownTitle, setShownTitle] = useState(title);
  if (open && title !== shownTitle) setShownTitle(title);
  const glass = useGlass();
  const shadcn = useShadcn();

  if (shadcn) {
    return (
      <ShadcnDialog open={open} title={shownTitle} wide={wide} listScrolls={listScrolls} still={still} onClose={onClose}>
        {children}
      </ShadcnDialog>
    );
  }
  if (glass) {
    return (
      <PaneDialog open={open} onClose={onClose} width={wide ? "wide" : "form"} listScrolls={listScrolls} still={still}>
        <GlassDialogTitle className="break-words">{shownTitle}</GlassDialogTitle>
        <GlassPane>{children}</GlassPane>
      </PaneDialog>
    );
  }
  return (
    <DialogPane open={open} title={shownTitle} width={wide ? "wide" : "form"} listScrolls={listScrolls} still={still} onClose={onClose}>
      {children}
    </DialogPane>
  );
}

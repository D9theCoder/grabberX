"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import type { ReactNode } from "react";
import { useGlass, useShadcn } from "@/components/look-provider";
import { Button } from "@/components/ui/button";
import { DialogPane } from "@/components/ui/dialog-pane";
import { GlassAlert } from "@/components/ui/glass";
import { ShadcnAlert } from "@/components/ui/shadcn";

export interface AlertProps {
  open: boolean;
  /** Cancel, Escape, and nothing else: an alert does not close from a click outside it. */
  onCancel: () => void;
  title: string;
  children?: ReactNode;
  /** The action's own name, e.g. "Remove". */
  confirmLabel: string;
  onConfirm: () => void;
  busy?: boolean;
  /** Asked over the viewer, which is dark in both themes. */
  dark?: boolean;
}

/** A small centered question, asked only before something is removed. */
export function Alert(props: AlertProps) {
  const { open, onCancel, title, children, confirmLabel, onConfirm, busy = false, dark } = props;
  const glass = useGlass();
  if (useShadcn()) return <ShadcnAlert {...props} />;
  if (glass) return <GlassAlert {...props} />;
  return (
    <DialogPane alert width="alert" dark={dark} open={open} title={title} onClose={() => !busy && onCancel()}>
      {children ? (
        <AlertDialog.Description render={<div />} className="m-0 mb-4 text-small break-words text-ink-2">
          {children}
        </AlertDialog.Description>
      ) : null}
      <div className="mt-4 grid grid-cols-2 gap-2">
        <AlertDialog.Close disabled={busy} render={<Button />}>
          Cancel
        </AlertDialog.Close>
        <Button className="!text-danger" loading={busy} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </DialogPane>
  );
}

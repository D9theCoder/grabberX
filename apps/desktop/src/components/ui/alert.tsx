"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import type { ReactNode } from "react";
import { useGlass, useShadcn } from "@/components/look-provider";
import { Button } from "@/components/ui/button";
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
}

/** A small centered question, asked only before something is removed. */
export function Alert(props: AlertProps) {
  const { open, onCancel, title, children, confirmLabel, onConfirm, busy = false } = props;
  const glass = useGlass();
  if (useShadcn()) return <ShadcnAlert {...props} />;
  if (glass) return <GlassAlert {...props} />;
  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop data-scrim className="fixed inset-0 z-[55] bg-black/25 transition-opacity duration-180 data-starting-style:opacity-0 data-ending-style:opacity-0" />
        <AlertDialog.Popup className="fixed top-1/2 left-1/2 z-[56] max-h-[calc(100dvh-32px)] w-[min(300px,calc(100vw-32px))] -translate-1/2 overflow-y-auto rounded-[14px] bg-surface px-4.5 pt-5.5 pb-4 text-center text-ink shadow-float outline-none transition-[scale,opacity] duration-240 ease-out data-starting-style:scale-[1.06] data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-140">
          <AlertDialog.Title className="m-0 mb-1.5 text-[14px] leading-5 font-semibold break-words">{title}</AlertDialog.Title>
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
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

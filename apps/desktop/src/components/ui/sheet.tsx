"use client";

import { Dialog } from "@base-ui/react/dialog";
import type { ReactNode } from "react";
import { useGlass, useShadcn } from "@/components/look-provider";
import { Button } from "@/components/ui/button";
import { GlassSheet } from "@/components/ui/glass";
import { ShadcnDialog } from "@/components/ui/shadcn";

/** A centered panel for a short task that sits on top of the page. */
export function Sheet({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const glass = useGlass();
  if (useShadcn()) {
    return (
      <ShadcnDialog done open={open} title={title} onClose={onClose}>
        {children}
      </ShadcnDialog>
    );
  }
  if (glass) {
    return (
      <GlassSheet open={open} title={title} onClose={onClose}>
        {children}
      </GlassSheet>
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
        <Dialog.Backdrop data-scrim className="fixed inset-0 z-[55] bg-black/25 transition-opacity duration-220 data-starting-style:opacity-0 data-ending-style:opacity-0" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-[56] flex max-h-[calc(100dvh-32px)] w-[min(440px,calc(100vw-32px))] -translate-1/2 flex-col gap-4 overflow-y-auto rounded-[14px] bg-surface p-5 text-ink shadow-float outline-none transition-[scale,opacity] duration-280 ease-slide data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-160">
          <div className="flex items-center justify-between gap-3">
            <Dialog.Title className="m-0 text-title">{title}</Dialog.Title>
            <Dialog.Close render={<Button variant="plain" size="sm" />}>Done</Dialog.Close>
          </div>
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

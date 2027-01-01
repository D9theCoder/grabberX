"use client";

import { Dialog } from "@base-ui/react/dialog";
import type { ReactNode } from "react";
import { useGlass, useShadcn } from "@/components/look-provider";
import { Button } from "@/components/ui/button";
import { DialogPane } from "@/components/ui/dialog-pane";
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
    <DialogPane open={open} title={title} onClose={onClose} bar={<Dialog.Close render={<Button variant="plain" size="sm" />}>Done</Dialog.Close>}>
      <div className="flex flex-col gap-4">{children}</div>
    </DialogPane>
  );
}

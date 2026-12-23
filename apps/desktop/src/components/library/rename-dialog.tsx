"use client";

import { Dialog } from "@base-ui/react/dialog";
import { useState, useTransition } from "react";
import { moveAccount } from "@/app/library/actions";
import { offerUndo } from "@/components/library/folder-undo";
import { GlassDialog, GlassDialogContent, GlassDialogTitle } from "@/components/liquid-glass/glass-dialog";
import { useGlass, useShadcn } from "@/components/look-provider";
import { Button } from "@/components/ui/button";
import { GlassPane } from "@/components/ui/glass";
import { ShadcnDialog } from "@/components/ui/shadcn";
import { TextField } from "@/components/ui/text-field";
import { moveAccountMessage } from "@/lib/update-messages";

function RenameForm({ folder, onDone }: { folder: string; onDone: () => void }) {
  const [name, setName] = useState(folder);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  function submit() {
    const target = name.trim();
    // The server re-checks everything; these two only save a round trip.
    if (target === "") {
      setError("Enter a folder name.");
      return;
    }
    // Case matters on purpose: a case-only rename (`acct` to `Acct`) is one the server supports.
    if (target === folder) {
      setError("That's already this folder's name.");
      return;
    }
    setError(null);
    startSaving(async () => {
      try {
        const result = await moveAccount(folder, target);
        if (result.ok) {
          const moved = result.data.folder;
          offerUndo(moveAccountMessage(folder, moved).text, async () => {
            const back = await moveAccount(moved, folder);
            return back.ok ? `${folder} has its old name again.` : back.error;
          });
          onDone();
        } else {
          setError(result.error);
        }
      } catch {
        setError("The folder couldn't be renamed.");
      }
    });
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className="flex flex-col gap-4"
    >
      <TextField
        label="New folder name"
        value={name}
        error={error ?? undefined}
        hint={error ? undefined : "Files and the download archive move with it, so nothing downloads again."}
        disabled={saving}
        autoFocus
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setName(event.target.value)}
      />
      <div className="flex justify-end gap-2">
        <Button disabled={saving} onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={saving}>
          Rename
        </Button>
      </div>
    </form>
  );
}

export function RenameDialog({ folder, onClose }: { folder: string | null; onClose: () => void }) {
  // Kept while the dialog fades out, so it never empties on the way.
  const [shown, setShown] = useState(folder);
  if (folder !== null && folder !== shown) setShown(folder);
  const glass = useGlass();
  const shadcn = useShadcn();
  const form = shown !== null ? <RenameForm key={shown} folder={shown} onDone={onClose} /> : null;

  if (shadcn) {
    return (
      <ShadcnDialog open={folder !== null} title={`Rename ${shown ?? ""}`} onClose={onClose}>
        {form}
      </ShadcnDialog>
    );
  }
  if (glass) {
    return (
      <GlassDialog
        open={folder !== null}
        onOpenChange={(open: boolean) => {
          if (!open) onClose();
        }}
      >
        <GlassDialogContent>
          <GlassDialogTitle className="break-all">Rename {shown}</GlassDialogTitle>
          <GlassPane>{form}</GlassPane>
        </GlassDialogContent>
      </GlassDialog>
    );
  }
  return (
    <Dialog.Root
      open={folder !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop data-scrim className="fixed inset-0 z-[55] bg-black/25 transition-opacity duration-180 data-starting-style:opacity-0 data-ending-style:opacity-0" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-[56] max-h-[calc(100dvh-32px)] w-[min(380px,calc(100vw-32px))] -translate-1/2 overflow-y-auto rounded-[14px] bg-surface p-5 text-ink shadow-float outline-none transition-[scale,opacity] duration-240 ease-out data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-140">
          <Dialog.Title className="m-0 mb-3 text-title break-all">Rename {shown}</Dialog.Title>
          {form}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

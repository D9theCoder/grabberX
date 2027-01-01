"use client";

import { useState, useTransition } from "react";
import { moveAccount } from "@/app/library/actions";
import { offerUndo } from "@/components/library/folder-undo";
import { Button } from "@/components/ui/button";
import { LookDialog } from "@/components/ui/look-dialog";
import { TextField } from "@/components/ui/text-field";
import { moveAccountMessage } from "@/lib/update-messages";

/** As `isValidFolderName` on the server: a name the app can open. */
const USABLE = /^[A-Za-z0-9_.-]{1,64}$/;

/** The nearest name that works: "old photos, 2019" becomes "old_photos_2019". */
function usableName(folder: string): string {
  return folder.replace(/[^A-Za-z0-9_.-]+/g, "_").replace(/^_+|[_.]+$/g, "").slice(0, 64);
}

function RenameForm({ folder, onDone, onRenamed }: { folder: string; onDone: () => void; onRenamed?: (folder: string) => void }) {
  const usable = USABLE.test(folder);
  const [name, setName] = useState(usable ? folder : usableName(folder));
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
          // A name that couldn't be opened is nothing to go back to.
          if (usable) offerUndo(moveAccountMessage(folder, moved).text, async () => {
            const back = await moveAccount(moved, folder);
            return back.ok ? `${folder} has its old name again.` : back.error;
          });
          onDone();
          onRenamed?.(moved);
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

export function RenameDialog({ folder, onClose, onRenamed }: { folder: string | null; onClose: () => void; onRenamed?: (folder: string) => void }) {
  // Kept while the dialog fades out, so it never empties on the way.
  const [shown, setShown] = useState(folder);
  if (folder !== null && folder !== shown) setShown(folder);
  return (
    <LookDialog open={folder !== null} title={`Rename ${shown ?? ""}`} onClose={onClose}>
      {shown !== null ? <RenameForm key={shown} folder={shown} onDone={onClose} onRenamed={onRenamed} /> : null}
    </LookDialog>
  );
}

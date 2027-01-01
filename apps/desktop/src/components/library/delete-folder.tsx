"use client";

import { useState } from "react";
import { deleteAccount, restoreAccount } from "@/app/library/actions";
import { offerUndo } from "@/components/library/folder-undo";
import { Alert } from "@/components/ui/alert";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";

function bodyOf(size: { files: number; bytes: number } | null, driveOnly: boolean): string {
  const what = size ? `All ${formatCount(size.files)} ${size.files === 1 ? "file" : "files"} (${formatBytes(size.bytes)})` : "Everything in the folder";
  if (driveOnly) return "It is only on Google Drive. Its files move to the trash there, which Google empties after 30 days.";
  return `${what} and the download history in it move to the Recycle Bin. If you download this account again, it starts from the beginning.`;
}

/** Asks before an account's whole folder goes to the Recycle Bin. A refusal is said here, with the question still open. */
export function DeleteFolderDialog({
  folder,
  size,
  driveOnly = false,
  onClose,
  onDeleted,
}: {
  folder: string | null;
  size: { files: number; bytes: number } | null;
  /** Nothing of it is on this PC. */
  driveOnly?: boolean;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  // What it last asked stays while it closes.
  const [asked, setAsked] = useState({ folder, size });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (folder !== null && folder !== asked.folder) {
    setAsked({ folder, size });
    setError(null);
  }

  function close() {
    setError(null);
    onClose();
  }

  async function confirm() {
    if (folder === null) return;
    setBusy(true);
    setError(null);
    try {
      const result = await deleteAccount(folder);
      if (!result.ok) return setError(result.error);
      const { onDrive } = result.data;
      const kept = onDrive > 0 && !driveOnly ? `. ${onDrive === 1 ? "Its copy" : `Its ${formatCount(onDrive)} copies`} on Google Drive ${onDrive === 1 ? "moves" : "move"} to the trash there, unless a phone has the files` : "";
      offerUndo(`Deleted ${folder}${kept}`, async () => {
        const back = await restoreAccount(folder).catch(() => null);
        if (back?.ok) return `Brought back ${folder}`;
        return back?.error ?? `${folder} couldn't be brought back. Restore it from the Recycle Bin.`;
      });
      close();
      onDeleted?.();
    } catch {
      setError("The folder couldn't be deleted.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Alert open={folder !== null} title={`Delete ${asked.folder ?? ""}?`} confirmLabel="Delete folder" busy={busy} onCancel={close} onConfirm={() => void confirm()}>
      {bodyOf(folder === null ? asked.size : size, driveOnly)}
      {error ? (
        <span role="alert" className="mt-2 block text-danger">
          {error}
        </span>
      ) : null}
    </Alert>
  );
}

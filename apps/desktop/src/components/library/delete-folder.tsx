"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { deleteAccount, restoreAccount } from "@/app/library/actions";
import { UndoBar } from "@/components/gallery/undo-bar";
import { Alert } from "@/components/ui/alert";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";

/** The folder that was just deleted. Outside the pages: deleting from an account's page leaves it for the Library. */
interface Offer {
  folder: string;
  text: string;
  plain?: boolean;
  files: [];
}

let offer: Offer | null = null;
const listeners = new Set<() => void>();
function setOffer(next: Offer | null) {
  offer = next;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Undo for a deleted folder, over whichever page is open. */
export function FolderUndo() {
  const router = useRouter();
  const current = useSyncExternalStore(subscribe, () => offer, () => null);

  async function undo() {
    if (!current) return;
    const { folder } = current;
    setOffer(null);
    const result = await restoreAccount(folder).catch(() => null);
    if (result?.ok) router.refresh();
    const text = result?.ok ? `Brought back ${folder}` : (result?.error ?? `${folder} couldn't be brought back. Restore it from the Recycle Bin.`);
    setOffer({ folder, text, plain: true, files: [] });
  }

  return <UndoBar deletion={current} onUndo={() => void undo()} onDismiss={() => current && offer === current && setOffer(null)} />;
}

function bodyOf(size: { files: number; bytes: number } | null): string {
  const what = size ? `All ${formatCount(size.files)} ${size.files === 1 ? "file" : "files"} (${formatBytes(size.bytes)})` : "Everything in the folder";
  return `${what} and the download history in it move to the Recycle Bin. If you download this account again, it starts from the beginning.`;
}

/** Asks before an account's whole folder goes to the Recycle Bin. A refusal is said here, with the question still open. */
export function DeleteFolderDialog({
  folder,
  size,
  onClose,
  onDeleted,
}: {
  folder: string | null;
  size: { files: number; bytes: number } | null;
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
      const kept = onDrive > 0 ? `. ${formatCount(onDrive)} ${onDrive === 1 ? "file stays" : "files stay"} on Google Drive` : "";
      setOffer({ folder, text: `Deleted ${folder}${kept}`, files: [] });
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
      {bodyOf(folder === null ? asked.size : size)}
      {error ? (
        <span role="alert" className="mt-2 block text-danger">
          {error}
        </span>
      ) : null}
    </Alert>
  );
}

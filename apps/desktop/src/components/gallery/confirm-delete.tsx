"use client";

import { useState } from "react";
import { Alert } from "@/components/ui/alert";

/** The name of a file of a site is a long number, which tells nobody which one it is. */
export const deleteOneTitle = (kind: "image" | "video"): string => `Delete this ${kind === "video" ? "video" : "photo"}?`;

/** What happens to deleted files; the archive keeps them either way. */
export function deleteBody(count: number, recycle: boolean, onDrive = 0): string {
  const one = count === 1;
  if (onDrive === count) return `${one ? "It is" : "They are"} only on Google Drive. ${one ? "It moves" : "They move"} to the trash there, which Google empties after 30 days.`;
  const them = one ? "it" : "them";
  const fate = recycle ? (one ? "It moves to the Recycle Bin." : "They move to the Recycle Bin.") : one ? "It is deleted for good." : "They are deleted for good.";
  return `${fate} A later update won't download ${them} again.${onDrive > 0 ? ` ${onDrive} of them ${onDrive === 1 ? "is" : "are"} only on Google Drive and ${onDrive === 1 ? "moves" : "move"} to the trash there.` : ""}`;
}

/** The question before files are deleted, over a page or over the viewer. */
export function ConfirmDelete({
  open,
  title,
  body,
  busy,
  tone,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  body: string;
  busy: boolean;
  tone: "page" | "viewer";
  onCancel: () => void;
  onConfirm: () => void;
}) {
  // The words last asked with, so a closing dialog keeps them.
  const [words, setWords] = useState({ title, body });
  if (open && (words.title !== title || words.body !== body)) setWords({ title, body });
  return (
    <Alert open={open} title={words.title} confirmLabel="Delete" busy={busy} dark={tone === "viewer"} onCancel={onCancel} onConfirm={onConfirm}>
      {words.body}
    </Alert>
  );
}

"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { useGlass, useShadcn } from "@/components/look-provider";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { usePresence } from "@/components/use-presence";
import { cn } from "@/lib/cn";

/** What happens to deleted files; the archive keeps them either way. */
export function deleteBody(count: number, recycle: boolean, onDrive = 0): string {
  const one = count === 1;
  if (onDrive === count) return `${one ? "It is" : "They are"} only on Google Drive. ${one ? "It moves" : "They move"} to the trash there, which Google empties after 30 days.`;
  const them = one ? "it" : "them";
  const fate = recycle ? (one ? "It moves to the Recycle Bin." : "They move to the Recycle Bin.") : one ? "It is deleted for good." : "They are deleted for good.";
  return `${fate} grabberX still remembers ${them} in the archive, so a later update will not download ${them} again.${onDrive > 0 ? ` ${onDrive} of them ${onDrive === 1 ? "is" : "are"} only on Google Drive and ${onDrive === 1 ? "goes" : "go"} to the trash there.` : ""}`;
}

const TONES = {
  page: { scrim: "bg-paper/80", panel: "border-line-strong bg-surface", body: "text-ink-2" },
  viewer: {
    scrim: "bg-stage/85",
    // The viewer is dark in both themes, so its buttons take their dark colours here (as glass.css gives the glass ones).
    panel: "border-on-stage/40 bg-stage [--color-danger:#ff6961] [--color-fill-2:rgb(255_255_255/0.26)] [--color-fill:rgb(255_255_255/0.16)] [--color-ink:var(--color-on-stage)]",
    body: "text-on-stage/80",
  },
};

/** The question before files are deleted: the look's own alert, or in Classic the app's over a page or the viewer. */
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
  tone: keyof typeof TONES;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const glass = useGlass();
  const shadcn = useShadcn();
  /** The look has a question of its own, which minds its focus and keys. */
  const own = glass || shadcn;
  const ref = useRef<HTMLDivElement>(null);
  const { shown } = usePresence(open, ref);
  // The words last asked with, so a closing dialog keeps them.
  const [words, setWords] = useState({ title, body });
  if (open && (words.title !== title || words.body !== body)) setWords({ title, body });
  const id = useId();

  // A passive effect: React puts focus back where it was during the commit, which would undo this from a layout one.
  useEffect(() => {
    if (!open || own) return;
    const opener = document.activeElement;
    ref.current?.querySelector("button")?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open, own]);

  if (own) {
    return (
      <Alert open={open} title={words.title} confirmLabel="Delete" busy={busy} onCancel={onCancel} onConfirm={onConfirm}>
        {words.body}
      </Alert>
    );
  }
  if (!shown) return null;

  // Nothing behind the question takes the keyboard while it is up.
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab" && event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") {
      if (!busy) onCancel();
      return;
    }
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const next = buttons.indexOf(document.activeElement as HTMLButtonElement) + (event.shiftKey ? -1 : 1);
    buttons.at(next % buttons.length)?.focus();
  }

  const look = TONES[tone];
  return (
    <div ref={ref} onKeyDown={onKeyDown} className={cn("motion-fade-in fixed inset-0 z-40 flex items-center justify-center p-4", look.scrim)}>
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-body`}
        className={cn("motion-dialog-in w-full max-w-md rounded-lg border p-6", look.panel)}
      >
        <h2 id={`${id}-title`} className="m-0 text-title break-all">
          {words.title}
        </h2>
        <p id={`${id}-body`} className={cn("mt-2 mb-0 text-body", look.body)}>
          {words.body}
        </p>
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button variant="secondary" className="!text-danger" loading={busy} onClick={onConfirm}>
            Delete
          </Button>
        </div>
      </div>
    </div>
  );
}

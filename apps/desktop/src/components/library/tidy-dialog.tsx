"use client";

import { useEffect, useState, useTransition } from "react";
import { previewTidy, tidyUp } from "@/app/library/actions";
import { Spinner } from "@/components/ui/button";
import { DialogActions, LookDialog } from "@/components/ui/look-dialog";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import type { TidyItem } from "@grabberx/shared/lib/singles";

interface Done {
  moved: number;
  left: number;
}

function TidyForm({ onClose, onDone }: { onClose: () => void; onDone: (result: Done) => void }) {
  const [items, setItems] = useState<TidyItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [moving, startMoving] = useTransition();

  useEffect(() => {
    let cancelled = false;
    previewTidy().then(
      (result) => {
        if (cancelled) return;
        if (result.ok) setItems(result.data);
        else setError(result.error);
      },
      () => {
        if (!cancelled) setError("The library couldn't be looked through. Try again.");
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  if (items === null && error === null) {
    return (
      <div className="flex items-center gap-2 py-4 text-label text-ink-2">
        <Spinner />
        <span>Looking for folders with one file…</span>
      </div>
    );
  }

  const count = items?.length ?? 0;
  const move = () =>
    startMoving(async () => {
      setError(null);
      const result = await tidyUp(items!.map((item) => item.folder)).catch(() => ({ ok: false, error: "The files couldn't be moved. Try again." }) as const);
      if (!result.ok) return setError(result.error);
      onDone(result.data);
      onClose();
    });

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (count > 0 && !moving) move();
      }}
      className="flex flex-col gap-4"
    >
      {count === 0 ? (
        error === null ? <p className="m-0 text-label text-ink-2">Every single file is in Singles already.</p> : null
      ) : (
        <>
          <p className="m-0 text-label text-ink-2">
            These folders hold one file from a link. The files move to Singles with their favorites and history, and the empty folders go to the Recycle Bin. Copies on Google Drive
            stay where they are.
          </p>
          <ul className="m-0 flex max-h-72 list-none flex-col gap-2 overflow-y-auto rounded-lg bg-sunken p-3">
            {items!.map((item) => (
              <li key={item.folder} className="min-w-0 text-label">
                <div className="truncate text-ink" title={item.title}>
                  {item.title}
                </div>
                <div className="truncate text-small text-ink-2 tabular-nums">
                  {item.site}, {formatBytes(item.bytes)}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {error ? (
        <p role="alert" className="m-0 text-label text-danger">
          {error}
        </p>
      ) : null}
      <DialogActions confirm={count === 0 ? "Move" : `Move ${formatCount(count)} ${count === 1 ? "file" : "files"}`} busy={moving} disabled={count === 0} onCancel={onClose} />
    </form>
  );
}

/** Shows which single files would move to Singles, and moves them once that is agreed to. */
export function TidyDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (result: Done) => void }) {
  return (
    <LookDialog open={open} title="Tidy up single files" wide onClose={onClose}>
      {open ? <TidyForm onClose={onClose} onDone={onDone} /> : null}
    </LookDialog>
  );
}

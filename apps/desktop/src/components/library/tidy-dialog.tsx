"use client";

import { useState, useTransition } from "react";
import { tidyUp } from "@/app/library/actions";
import { DialogActions, LookDialog } from "@/components/ui/look-dialog";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import type { TidyItem } from "@grabberx/shared/lib/singles";

interface Done {
  moved: number;
  left: number;
}

function TidyForm({ items, onClose, onDone }: { items: readonly TidyItem[]; onClose: () => void; onDone: (result: Done) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [moving, startMoving] = useTransition();
  const count = items.length;
  const move = () =>
    startMoving(async () => {
      setError(null);
      const result = await tidyUp(items.map((item) => item.folder)).catch(() => ({ ok: false, error: "The files couldn't be moved. Try again." }) as const);
      if (!result.ok) return setError(result.error);
      onDone(result.data);
      onClose();
    });

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!moving) move();
      }}
      className="flex flex-col gap-4"
    >
      <p className="m-0 text-label text-ink-2">
        These folders hold one file from a link. The files move to Singles with their favorites and history, and the empty folders move to the Recycle Bin. Copies on Google Drive stay
        where they are.
      </p>
      <ul className="m-0 flex max-h-72 list-none flex-col gap-2 overflow-y-auto rounded-lg bg-sunken p-3">
        {items.map((item) => (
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
      {error ? (
        <p role="alert" className="m-0 text-label text-danger">
          {error}
        </p>
      ) : null}
      <DialogActions confirm={`Move ${formatCount(count)} ${count === 1 ? "file" : "files"}`} busy={moving} onCancel={onClose} />
    </form>
  );
}

/** Shows which single files would move to Singles, and moves them once that is agreed to. It opens only when there are some. */
export function TidyDialog({ items, onClose, onDone }: { items: readonly TidyItem[] | null; onClose: () => void; onDone: (result: Done) => void }) {
  // Kept while the dialog fades out, so it never empties on the way.
  const [shown, setShown] = useState(items);
  if (items !== null && items !== shown) setShown(items);
  return (
    <LookDialog open={items !== null} title="Tidy up single files" wide onClose={onClose}>
      {shown ? <TidyForm items={shown} onClose={onClose} onDone={onDone} /> : null}
    </LookDialog>
  );
}

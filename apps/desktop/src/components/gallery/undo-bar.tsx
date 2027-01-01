"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useShadcn } from "@/components/look-provider";
import { FloatingPanel } from "@/components/ui/glass";
import { toast } from "@/components/shadcn/toast";
import { restoreFiles } from "@/app/library/[account]/actions";
import { FILE_BATCH } from "@grabberx/shared/lib/gallery";
import { cn } from "@/lib/cn";
import { formatCount } from "@grabberx/shared/lib/format";

/** Files that just went to the Recycle Bin, by account, with their ids in the grid. */
export interface Deletion {
  text: string;
  /** Only says something; there is nothing to undo. */
  plain?: boolean;
  files: { account: string; path: string; id: string }[];
}

/** Long enough to reach the button, short enough that an Undo much later can't surprise anyone. */
const UNDO_MS = 8000;

/** Brings deleted files back from the Recycle Bin. Answers the ids that came back and what to say. */
export async function undoDeletion(deletion: Deletion): Promise<{ restored: Set<string>; text: string }> {
  const byAccount = new Map<string, Deletion["files"]>();
  for (const file of deletion.files) {
    const list = byAccount.get(file.account) ?? [];
    list.push(file);
    byAccount.set(file.account, list);
  }
  const restored = new Set<string>();
  let problem: string | undefined;
  for (const [account, files] of byAccount) {
    for (let from = 0; from < files.length; from += FILE_BATCH) {
      const batch = files.slice(from, from + FILE_BATCH);
      const result = await restoreFiles(account, batch.map((file) => file.path));
      if (!result.ok) {
        problem = result.error;
        break;
      }
      const back = new Set(result.restored);
      for (const file of batch) if (back.has(file.path)) restored.add(file.id);
    }
  }
  const missed = deletion.files.length - restored.size;
  if (missed > 0) {
    return {
      restored,
      text: problem ?? `${formatCount(missed)} ${missed === 1 ? "file" : "files"} couldn't be brought back. Restore ${missed === 1 ? "it" : "them"} from the Recycle Bin.`,
    };
  }
  return { restored, text: restored.size === 1 ? "Brought back 1 file" : `Brought back ${formatCount(restored.size)} files` };
}

/**
 * A bar at the bottom of the window after a delete that went to the Recycle Bin, with Undo. It sits above the
 * viewer too, so a delete there can be undone without closing it, and leaves on its own after a few seconds.
 */
export function UndoBar(props: UndoBarProps) {
  return useShadcn() ? <UndoToast {...props} /> : <OwnUndoBar {...props} />;
}

interface UndoBarProps {
  deletion: Deletion | null;
  onUndo: () => void;
  onDismiss: () => void;
}

/** The same offer as one of shadcn's toasts, which stays while the pointer is on it by itself. */
function UndoToast({ deletion, onUndo, onDismiss }: UndoBarProps) {
  const calls = useRef({ onUndo, onDismiss });
  useEffect(() => {
    calls.current = { onUndo, onDismiss };
  });
  useEffect(() => {
    if (!deletion) return;
    const id = toast.add({
      title: deletion.text,
      timeout: UNDO_MS,
      ...(deletion.plain ? {} : { actionProps: { children: "Undo", onClick: () => calls.current.onUndo() } }),
      onClose: () => calls.current.onDismiss(),
    });
    return () => toast.close(id);
  }, [deletion]);
  return null;
}

function OwnUndoBar({ deletion, onUndo, onDismiss }: UndoBarProps) {
  const [hovered, setHovered] = useState(false);
  const dismiss = useRef(onDismiss);
  useEffect(() => {
    dismiss.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    if (!deletion || hovered) return;
    const timer = window.setTimeout(() => dismiss.current(), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [deletion, hovered]);

  if (!deletion || typeof document === "undefined") return null;
  return createPortal(
    <FloatingPanel
      role="status"
      aria-live="polite"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      className="motion-menu-in fixed bottom-5 left-1/2 z-[57] flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-3 py-1.5 pr-1.5 pl-4 text-small"
      plain="rounded-[12px] bg-surface text-ink shadow-float"
    >
      <span className={cn("min-w-0", deletion.plain ? "py-1.5 pr-2.5" : "truncate")}>{deletion.text}</span>
      {deletion.plain ? null : (
        <button
          type="button"
          onClick={onUndo}
          className="h-control-sm flex-none rounded-sm px-2.5 font-medium text-link transition-colors duration-press hover:bg-fill"
        >
          Undo
        </button>
      )}
    </FloatingPanel>,
    document.body,
  );
}

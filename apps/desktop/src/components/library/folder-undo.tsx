"use client";

import { useRouter } from "next/navigation";
import { useSyncExternalStore } from "react";
import { UndoBar } from "@/components/gallery/undo-bar";

/** What was just done to an account's folder. Outside the pages: deleting from an account's page leaves it for the Library. */
interface Offer {
  text: string;
  plain?: boolean;
  files: [];
  /** Takes it back, and answers what to say then. */
  undo?: () => Promise<string>;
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

export function offerUndo(text: string, undo: () => Promise<string>): void {
  setOffer({ text, undo, files: [] });
}

/** Undo for a deleted or renamed folder, over whichever page is open. */
export function FolderUndo() {
  const router = useRouter();
  const current = useSyncExternalStore(subscribe, () => offer, () => null);

  async function undo() {
    if (!current?.undo) return;
    setOffer(null);
    const text = await current.undo().catch(() => "That couldn't be undone. Try again.");
    router.refresh();
    setOffer({ text, plain: true, files: [] });
  }

  return <UndoBar deletion={current} onUndo={() => void undo()} onDismiss={() => current && offer === current && setOffer(null)} />;
}

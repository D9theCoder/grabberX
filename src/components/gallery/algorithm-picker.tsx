"use client";

import { useEffect, useRef } from "react";
import type { KeyboardEvent } from "react";
import type { SmoothChoice } from "@/app/settings/smooth-actions";
import { CheckIcon } from "@/components/icons";
import { ALGORITHM_CHOICES, ALGORITHMS } from "@/lib/interpolation";

/**
 * Which algorithm smooths the video, over the control bar. It is part of the player rather than a menu of the app's,
 * so it also shows in fullscreen.
 */
export function AlgorithmPicker({ choice, onChoose, onClose }: { choice: SmoothChoice; onChoose: (change: Partial<SmoothChoice>) => void; onClose: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  const searching = choice.algorithm === "search" || choice.algorithm === "nvof";

  useEffect(() => {
    panel.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
    const away = (event: PointerEvent) => {
      const target = event.target as Element;
      // The button that opened it closes it itself.
      if (!panel.current?.contains(target) && !target.closest("[data-algorithm-button]")) onClose();
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [onClose]);

  // The viewer takes arrows and Escape for itself, which here belong to the list.
  function onKeyDown(event: KeyboardEvent) {
    const rows = Array.from(panel.current?.querySelectorAll<HTMLElement>('[role="radio"]') ?? []);
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") onClose();
    else if (event.key === "ArrowDown" || event.key === "ArrowRight") rows[(at + 1) % rows.length]?.focus();
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft") rows[(at - 1 + rows.length) % rows.length]?.focus();
    else if (event.key !== "Enter" && event.key !== " ") return;
    if (event.key !== "Enter" && event.key !== " ") event.preventDefault();
    event.stopPropagation();
  }

  const row = (key: string, checked: boolean, label: string, hint: string | null, choose: () => void) => (
    <button
      key={key}
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={choose}
      className="flex w-full items-start gap-2 rounded-md px-2 py-1 text-left hover:bg-on-stage/15 focus-visible:bg-on-stage/15"
    >
      <span className="flex h-5 w-3.5 flex-none items-center">{checked ? <CheckIcon className="size-3.5" strokeWidth={2.25} /> : null}</span>
      <span className="min-w-0">
        <span className="block text-label">{label}</span>
        {hint ? <span className="block text-small text-on-stage/70">{hint}</span> : null}
      </span>
    </button>
  );

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label="Interpolation algorithm"
      onKeyDown={onKeyDown}
      className="absolute right-3 bottom-full z-30 mb-1 max-h-[min(28rem,60dvh)] w-72 max-w-[calc(100%-1.5rem)] overflow-y-auto rounded-xl border border-on-stage/20 bg-stage/95 p-1.5 text-on-stage"
    >
      <p className="m-0 px-2 py-1 text-small font-semibold">Algorithm</p>
      <div role="radiogroup" aria-label="Algorithm">
        {ALGORITHM_CHOICES.map((entry) => row(entry.id, choice.algorithm === entry.id, entry.label, entry.hint, () => onChoose({ algorithm: entry.id })))}
      </div>
      {searching ? (
        <>
          <p className="m-0 mt-1 border-t border-on-stage/20 px-2 pt-2 pb-1 text-small font-semibold">Method</p>
          <div role="radiogroup" aria-label="Method">
            {ALGORITHMS.map((entry) => row(String(entry.value), choice.method === entry.value, entry.label, null, () => onChoose({ method: entry.value })))}
          </div>
        </>
      ) : null}
    </div>
  );
}

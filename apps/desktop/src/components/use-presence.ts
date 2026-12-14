"use client";

import { useLayoutEffect, useState } from "react";
import type { RefObject } from "react";
import { animate, finishedOf } from "@/lib/motion";

const EXIT_MS = 140;

/**
 * Keeps a menu or dialog on screen for its exit: when `value` turns empty, the element in `ref` shrinks a little and
 * fades out, then goes. `shown` is the value to render, the last one while leaving, so the content does not blank
 * out mid-fade. Opening again during the exit takes the new value at once.
 */
export function usePresence<V>(value: V | null | undefined | false, ref: RefObject<HTMLElement | null>): { shown: V | null; leaving: boolean } {
  const live = value ? value : null;
  const [kept, setKept] = useState<V | null>(live);
  // Adjusted during render, as React recommends for state that follows a prop.
  if (live !== null && live !== kept) setKept(live);
  const leaving = live === null && kept !== null;

  useLayoutEffect(() => {
    if (!leaving) return;
    const element = ref.current;
    const exit = element
      ? animate(element, [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(0.96)" }], {
          duration: EXIT_MS,
          easing: "cubic-bezier(0.4, 0, 1, 1)",
          fill: "forwards",
        })
      : null;
    if (element) element.style.pointerEvents = "none";
    let alive = true;
    void finishedOf(exit, EXIT_MS + 200).then(() => {
      if (alive) setKept(null);
    });
    return () => {
      alive = false;
      exit?.cancel();
      if (element) element.style.pointerEvents = "";
    };
  }, [leaving, ref]);

  return { shown: live ?? kept, leaving };
}

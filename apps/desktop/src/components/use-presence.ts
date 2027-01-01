"use client";

import { useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { animate, DURATION, EASE_OUT, finishedOf } from "@/lib/motion";

const GONE = { opacity: 0, scale: "0.97" };
const HERE = { opacity: 1, scale: "1" };

/** How it looks at this moment, halfway in or out. */
function poseOf(element: HTMLElement) {
  const { opacity, scale } = getComputedStyle(element);
  return { opacity, scale: scale === "none" ? "1" : scale };
}

/**
 * Keeps a menu or dialog on screen for its exit: when `value` turns empty, the element in `ref` shrinks a little and
 * fades out, then goes. `shown` is the value to render, the last one while leaving, so the content does not blank
 * out mid-fade. Opening again during the exit takes the new value at once. Both ways begin where the other one got to.
 */
export function usePresence<V>(value: V | null | undefined | false, ref: RefObject<HTMLElement | null>): { shown: V | null; leaving: boolean } {
  const live = value ? value : null;
  const [kept, setKept] = useState<V | null>(live);
  // Adjusted during render, as React recommends for state that follows a prop.
  if (live !== null && live !== kept) setKept(live);
  const leaving = live === null && kept !== null;

  const leftAt = useRef<Keyframe | null>(null);

  useLayoutEffect(() => {
    if (leaving) return;
    const from = leftAt.current;
    leftAt.current = null;
    if (from && ref.current) animate(ref.current, [from, HERE], { duration: DURATION.menu, easing: EASE_OUT });
  }, [leaving, ref]);

  useLayoutEffect(() => {
    if (!leaving) return;
    const element = ref.current;
    const exit = element ? animate(element, [poseOf(element), GONE], { duration: DURATION.exit, easing: EASE_OUT, fill: "forwards" }) : null;
    if (element) element.style.pointerEvents = "none";
    let alive = true;
    void finishedOf(exit, DURATION.exit + 200).then(() => {
      if (!alive) return;
      leftAt.current = null;
      setKept(null);
    });
    return () => {
      alive = false;
      leftAt.current = element?.isConnected ? poseOf(element) : null;
      exit?.cancel();
      if (element) element.style.pointerEvents = "";
    };
  }, [leaving, ref]);

  return { shown: live ?? kept, leaving };
}

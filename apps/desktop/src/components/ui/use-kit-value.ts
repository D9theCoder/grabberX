"use client";

import { useEffect, useRef, useState } from "react";

/** Longer than the kit's springs take, and than the moment between a save's end and the new value. */
const REFUSED_AFTER_MS = 600;

/**
 * The kit's switch and checkbox keep their own state and follow `checked` by themselves. Only a change that was refused
 * leaves them wrong: then `drawing` moves on, and the control keyed by it is drawn again from the real value. That ends
 * whatever motion it is in, so it waits until the answer is sure: right after a save, or between two quick presses,
 * `checked` is behind what was asked for and nothing was refused.
 */
export function useKitValue(checked: boolean, onChange: (checked: boolean) => void, disabled?: boolean) {
  const asked = useRef<boolean | null>(null);
  const [drawing, setDrawing] = useState(0);
  useEffect(() => {
    if (disabled || asked.current === null) return;
    if (asked.current === checked) {
      asked.current = null;
      return;
    }
    const timer = setTimeout(() => {
      asked.current = null;
      setDrawing((count) => count + 1);
    }, REFUSED_AFTER_MS);
    return () => clearTimeout(timer);
  }, [checked, disabled]);
  return {
    drawing,
    change(next: boolean) {
      asked.current = next;
      onChange(next);
    },
  };
}

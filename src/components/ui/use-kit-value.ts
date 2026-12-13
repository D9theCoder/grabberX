"use client";

import { useEffect, useRef, useState } from "react";

/**
 * The kit's switch and checkbox keep their own state. When a change was refused, `drawing` moves on, and the control
 * keyed by it is drawn again from the real value.
 */
export function useKitValue(checked: boolean, onChange: (checked: boolean) => void, disabled?: boolean) {
  const asked = useRef<boolean | null>(null);
  const [drawing, setDrawing] = useState(0);
  useEffect(() => {
    if (disabled || asked.current === null) return;
    if (asked.current !== checked) setDrawing((count) => count + 1);
    asked.current = null;
  }, [checked, disabled]);
  return {
    drawing,
    change(next: boolean) {
      asked.current = next;
      onChange(next);
    },
  };
}

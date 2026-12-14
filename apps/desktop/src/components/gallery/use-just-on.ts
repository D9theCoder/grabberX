"use client";

import { useEffect, useRef, useState } from "react";

/** True for a moment after `value` turns on while mounted, so a pop plays when something is switched on but not when it mounts already on. */
export function useJustOn(value: boolean, ms = 450): boolean {
  const previous = useRef(value);
  const [just, setJust] = useState(false);
  useEffect(() => {
    const turnedOn = value && !previous.current;
    previous.current = value;
    if (!turnedOn) return;
    setJust(true);
    const timer = setTimeout(() => setJust(false), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return just;
}

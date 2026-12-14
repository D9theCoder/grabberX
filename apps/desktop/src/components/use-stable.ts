"use client";

import { useCallback, useLayoutEffect, useRef } from "react";

/** A callback that never changes and always runs the latest `fn`, for memoised children and long-lived listeners. */
export function useStable<Args extends unknown[], Result>(fn: (...args: Args) => Result): (...args: Args) => Result {
  const latest = useRef(fn);
  useLayoutEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args: Args) => latest.current(...args), []);
}

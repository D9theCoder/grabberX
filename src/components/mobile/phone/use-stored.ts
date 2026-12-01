"use client";

import { useCallback, useEffect, useState } from "react";

/** A choice from `choices` that this phone remembers. */
export function useStored<T extends string | number>(
  key: string,
  fallback: T,
  choices: readonly T[],
): [T, (value: T) => void] {
  const [value, setValue] = useState(fallback);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(key);
      const match = choices.find((choice) => String(choice) === saved);
      if (match !== undefined) setValue(match);
    } catch {
      // Storage can throw in restricted browser modes; the fallback stands.
    }
    // The choices are constants.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const change = useCallback(
    (next: T) => {
      setValue(next);
      try {
        window.localStorage.setItem(key, String(next));
      } catch {
        // Not remembered, which is all.
      }
    },
    [key],
  );

  return [value, change];
}

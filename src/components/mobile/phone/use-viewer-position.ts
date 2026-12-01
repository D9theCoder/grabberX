"use client";

import { useCallback, useState } from "react";
import type { ViewerFile } from "@/components/gallery/sections";
import { useBackLayer } from "@/components/mobile/phone/use-back-layer";

/**
 * Which file the viewer shows, kept by id so a changing list doesn't move it. When that file leaves the list
 * (unfavorited in a favorites view), the one now in its place is shown. `index` is -1 while closed.
 */
export function useViewerPosition(files: readonly ViewerFile[]) {
  const [at, setAt] = useState<{ id: string; index: number } | null>(null);
  const found = at ? files.findIndex((file) => file.id === at.id) : -1;
  const index = !at ? -1 : found >= 0 ? found : Math.min(at.index, files.length - 1);

  const open = useCallback(
    (next: number) => {
      const file = files[next];
      if (file) setAt({ id: file.id, index: next });
    },
    [files],
  );
  const close = useCallback(() => setAt(null), []);
  useBackLayer(index >= 0, close);

  return { index, open, close };
}

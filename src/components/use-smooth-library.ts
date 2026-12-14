"use client";

import { useEffect, useState } from "react";
import type { RefObject } from "react";
import type { AiStatus, SmoothLibrary } from "@grabberx/shared/lib/smooth-cache";

/** While something is being processed or set up, and otherwise. */
const BUSY_POLL_MS = 1500;
const IDLE_POLL_MS = 3000;

/** The processed videos and the AI engine's state, asked again while `root` is on screen. */
export function useSmoothLibrary(initial: SmoothLibrary, root: RefObject<HTMLElement | null>) {
  const [library, setLibrary] = useState(initial);
  const [ai, setAi] = useState<AiStatus | null>(null);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      let busy = false;
      // Every settings panel stays mounted; a hidden one has nothing to keep up to date.
      if (document.visibilityState === "visible" && root.current?.offsetParent) {
        const next = (await fetch("/api/smooth/library", { cache: "no-store" })
          .then((response) => (response.ok ? response.json() : null))
          .catch(() => null)) as { library: SmoothLibrary; engine: AiStatus } | null;
        if (stopped) return;
        if (next) {
          setLibrary(next.library);
          setAi(next.engine);
          busy = next.engine.state === "installing" || next.library.items.some((item) => item.state === "processing" || item.state === "waiting");
        }
      }
      timer = setTimeout(() => void poll(), busy ? BUSY_POLL_MS : IDLE_POLL_MS);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [refresh, root]);

  return { library, ai, reload: () => setRefresh((count) => count + 1) };
}

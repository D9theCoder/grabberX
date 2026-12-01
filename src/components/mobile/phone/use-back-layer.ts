"use client";

import { useCallback, useEffect, useRef } from "react";

interface Layer {
  id: number;
  close: () => void;
  popped: boolean;
}

const layers: Layer[] = [];
let nextId = 1;
let ownBacks = 0;
let listening = false;

function onPopState(): void {
  if (ownBacks > 0) {
    ownBacks -= 1;
    return;
  }
  const layer = layers.pop();
  if (!layer) return;
  layer.popped = true;
  layer.close();
}

/**
 * While `open`, the Android Back gesture closes this layer (menu, sheet, viewer, select mode) instead of
 * leaving the page. Closing it any other way takes its history entry away again.
 */
export function useBackLayer(open: boolean, close: () => void): void {
  const latest = useRef(close);
  latest.current = close;
  const stable = useCallback(() => latest.current(), []);

  useEffect(() => {
    if (!open) return;
    if (!listening) {
      listening = true;
      window.addEventListener("popstate", onPopState);
    }
    const layer: Layer = { id: nextId++, close: stable, popped: false };
    layers.push(layer);
    window.history.pushState({ phoneLayer: layer.id }, "");
    return () => {
      const at = layers.indexOf(layer);
      if (at >= 0) layers.splice(at, 1);
      // After a link was followed the current entry is the new page's, which must not be undone.
      if (!layer.popped && (window.history.state as { phoneLayer?: number } | null)?.phoneLayer === layer.id) {
        ownBacks += 1;
        window.history.back();
      }
    };
  }, [open, stable]);
}

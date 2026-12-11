"use client";

import { useEffect, useState } from "react";
import { LOOK_COOKIE } from "./look-cookie";

export type Look = "classic" | "glass";

export const LOOKS: ReadonlyArray<{ value: Look; label: string }> = [
  { value: "classic", label: "Classic" },
  { value: "glass", label: "Liquid Glass" },
];

export const LOOK_STORAGE_KEY = "gather-look";
const CHANGE_EVENT = "gather-look-change";

/**
 * Runs in <head> before the first paint, like the theme's script. Classic is the absence of `data-look`, so none of
 * its styles depend on this having run. The phone pages under /m have one look and never get the attribute.
 */
export const LOOK_INIT_SCRIPT = `(function(){try{if(!/^\\/m(\\/|$)/.test(location.pathname)&&localStorage.getItem("${LOOK_STORAGE_KEY}")==="glass")document.documentElement.dataset.look="glass";}catch(e){}})();`;

export function readLook(): Look {
  try {
    return localStorage.getItem(LOOK_STORAGE_KEY) === "glass" ? "glass" : "classic";
  } catch {
    return "classic";
  }
}

function paint(look: Look, animate: boolean) {
  const root = document.documentElement;
  if ((root.dataset.look === "glass") === (look === "glass")) return;
  const swap = () => {
    if (look === "glass") root.dataset.look = "glass";
    else delete root.dataset.look;
  };
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (animate && !reduced && typeof document.startViewTransition === "function") document.startViewTransition(swap);
  else swap();
}

export function setLook(look: Look) {
  try {
    if (look === "glass") localStorage.setItem(LOOK_STORAGE_KEY, look);
    else localStorage.removeItem(LOOK_STORAGE_KEY);
  } catch {
    /* private mode: the choice lasts for this page only */
  }
  saveLookCookie(look);
  paint(look, true);
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
}

export function saveLookCookie(look: Look) {
  const age = look === "glass" ? 60 * 60 * 24 * 365 : 0;
  document.cookie = `${LOOK_COOKIE}=${look}; path=/; max-age=${age}; samesite=lax`;
}

/** The saved choice. Null on the server and the first client render, so hydration matches. */
export function useLook(): Look | null {
  const [look, setState] = useState<Look | null>(null);
  useEffect(() => {
    const sync = () => setState(readLook());
    sync();
    const onStorage = (event: StorageEvent) => {
      if (event.key !== LOOK_STORAGE_KEY) return;
      paint(readLook(), false);
      sync();
    };
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return look;
}

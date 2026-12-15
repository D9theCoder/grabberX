"use client";

/** The two choices of how the app looks: light or dark, and whose controls it uses. */
import { useEffect, useState } from "react";
import { LOOK_COOKIE, parseLook } from "./look-cookie";
import type { Look } from "./look-cookie";
import { prefersReducedMotion } from "./motion";

export type ThemePreference = "system" | "light" | "dark";
export type Theme = "light" | "dark";
export type { Look } from "./look-cookie";

export const LOOKS: ReadonlyArray<{ value: Look; label: string }> = [
  { value: "classic", label: "Classic" },
  { value: "glass", label: "Liquid Glass" },
  { value: "shadcn", label: "shadcn" },
];

const THEME_STORAGE_KEY = "gather-theme";
const THEME_EVENT = "gather-theme-change";
const LOOK_STORAGE_KEY = "gather-look";
const LOOK_EVENT = "gather-look-change";
const DARK_QUERY = "(prefers-color-scheme: dark)";

// Both scripts run in <head> before the first paint, so a reload never flashes the wrong appearance. They are plain
// ES5 in a string: they execute before any bundle loads. Classic is the absence of `data-look`, so none of its styles
// depend on the second one having run.
export const THEME_INIT_SCRIPT = `(function(){try{var p=localStorage.getItem("${THEME_STORAGE_KEY}");var d=p==="dark"||(p!=="light"&&matchMedia("${DARK_QUERY}").matches);var r=document.documentElement;r.dataset.theme=d?"dark":"light";r.style.colorScheme=d?"dark":"light";}catch(e){}})();`;
export const LOOK_INIT_SCRIPT = `(function(){try{var l=localStorage.getItem("${LOOK_STORAGE_KEY}");if(l==="glass"||l==="shadcn")document.documentElement.dataset.look=l;}catch(e){}})();`;

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* private mode: the choice lasts for this page only */
  }
}

function repaint(swap: () => void, animate: boolean): void {
  if (animate && !prefersReducedMotion() && typeof document.startViewTransition === "function") {
    document.startViewTransition(swap);
  } else {
    swap();
  }
}

/** Runs `sync` now and on each change, whether made here or in another window, which also repaints first. */
function watch(key: string, event: string, sync: () => void, repaintFromOtherWindow: () => void): () => void {
  sync();
  const onStorage = (change: StorageEvent) => {
    if (change.key !== key) return;
    repaintFromOtherWindow();
    sync();
  };
  window.addEventListener(event, sync);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(event, sync);
    window.removeEventListener("storage", onStorage);
  };
}

function readPreference(): ThemePreference {
  const saved = stored(THEME_STORAGE_KEY);
  return saved === "light" || saved === "dark" ? saved : "system";
}

function themeOf(preference: ThemePreference): Theme {
  if (preference !== "system") return preference;
  return typeof matchMedia === "function" && matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

function paintTheme(theme: Theme, animate: boolean): void {
  const root = document.documentElement;
  if (root.dataset.theme === theme) return;
  repaint(() => {
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
  }, animate);
  void window.gatherShell?.setTheme?.(theme);
}

function setThemePreference(preference: ThemePreference): void {
  store(THEME_STORAGE_KEY, preference === "system" ? null : preference);
  paintTheme(themeOf(preference), true);
  window.dispatchEvent(new CustomEvent(THEME_EVENT));
}

/**
 * The saved preference and the theme on screen. Both start as "system"/"light" on the server and the first
 * client render, then catch up after mount, so hydration matches.
 */
export function useTheme() {
  const [preference, setPreference] = useState<ThemePreference>("system");
  const [theme, setTheme] = useState<Theme>("light");

  useEffect(() => {
    const sync = () => {
      const next = readPreference();
      setPreference(next);
      setTheme(themeOf(next));
    };
    const media = matchMedia(DARK_QUERY);
    const onSystem = () => {
      if (readPreference() === "system") paintTheme(themeOf("system"), true);
      sync();
    };
    media.addEventListener("change", onSystem);
    const unwatch = watch(THEME_STORAGE_KEY, THEME_EVENT, sync, () => paintTheme(themeOf(readPreference()), false));
    void window.gatherShell?.setTheme?.(themeOf(readPreference()));
    return () => {
      media.removeEventListener("change", onSystem);
      unwatch();
    };
  }, []);

  return { preference, theme, choose: setThemePreference };
}

export function readLook(): Look {
  return parseLook(stored(LOOK_STORAGE_KEY));
}

function paintLook(look: Look, animate: boolean): void {
  const root = document.documentElement;
  if (parseLook(root.dataset.look) === look) return;
  repaint(() => {
    if (look === "classic") delete root.dataset.look;
    else root.dataset.look = look;
  }, animate);
}

export function saveLookCookie(look: Look): void {
  const age = look === "classic" ? 0 : 60 * 60 * 24 * 365;
  document.cookie = `${LOOK_COOKIE}=${look}; path=/; max-age=${age}; samesite=lax`;
}

export function setLook(look: Look): void {
  store(LOOK_STORAGE_KEY, look === "classic" ? null : look);
  saveLookCookie(look);
  paintLook(look, true);
  window.dispatchEvent(new CustomEvent(LOOK_EVENT));
}

/** The saved choice. Null on the server and the first client render, so hydration matches. */
export function useLook(): Look | null {
  const [look, setState] = useState<Look | null>(null);
  useEffect(() => {
    const sync = () => setState(readLook());
    return watch(LOOK_STORAGE_KEY, LOOK_EVENT, sync, () => paintLook(readLook(), false));
  }, []);
  return look;
}

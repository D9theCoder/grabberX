"use client";

import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { GlassTuning } from "@/components/glass-tuning";
import { GLASS_COOKIE, STANDARD_GLASS } from "@/lib/glass-settings";
import type { GlassSettings } from "@/lib/glass-settings";
import { readLook, saveLookCookie, useLook } from "@/lib/look";
import type { Look } from "@/lib/look";

const Glass = createContext(false);

const Settings = createContext<{ settings: GlassSettings; change: (next: GlassSettings) => void }>({
  settings: STANDARD_GLASS,
  change: () => {},
});

/**
 * Tells the controls which look to draw. `initial` and `initialGlass` are what the server read from the cookies, so
 * the first paint already has the right ones. The phone pages under /m have one look.
 */
export function LookProvider({ initial, initialGlass, children }: { initial: Look; initialGlass: GlassSettings; children: ReactNode }) {
  const saved = useLook();
  const phone = /^\/m(\/|$)/.test(usePathname());
  const glass = !phone && (saved ?? initial) === "glass";
  const [settings, setSettings] = useState(initialGlass);
  const change = useCallback((next: GlassSettings) => {
    setSettings(next);
    document.cookie = `${GLASS_COOKIE}=${encodeURIComponent(JSON.stringify(next))}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
  }, []);
  const value = useMemo(() => ({ settings, change }), [settings, change]);
  useEffect(() => saveLookCookie(readLook()), []);
  return (
    <Glass.Provider value={glass}>
      <Settings.Provider value={value}>
        {glass ? <GlassTuning settings={settings} /> : null}
        {children}
      </Settings.Provider>
    </Glass.Provider>
  );
}

/** True where controls are the Liquid Glass kit's. */
export function useGlass(): boolean {
  return useContext(Glass);
}

/** How the glass is drawn, and the way to change it. */
export function useGlassSettings() {
  return useContext(Settings);
}

/** For a component the server renders too: both are given, the browser's look picks one. */
export function InLook({ classic, glass }: { classic: ReactNode; glass: ReactNode }) {
  return useGlass() ? glass : classic;
}

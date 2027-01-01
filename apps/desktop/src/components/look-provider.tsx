"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { CLEAR_TINT, GlassTuning } from "@/components/glass-tuning";
import { GlassSurfaceProvider } from "@/components/liquid-glass/glass-surface";
import { GLASS_COOKIE, hasFace, STANDARD_GLASS } from "@grabberx/shared/lib/glass-settings";
import type { GlassSettings } from "@grabberx/shared/lib/glass-settings";
import { readLook, saveLookCookie, useLook } from "@/lib/appearance";
import type { Look } from "@/lib/appearance";
import { Toaster } from "@/components/shadcn/toast";
import { TooltipProvider } from "@/components/shadcn/tooltip";

const LookContext = createContext<Look>("classic");

const Settings = createContext<{ settings: GlassSettings; change: (next: GlassSettings) => void }>({
  settings: STANDARD_GLASS,
  change: () => {},
});

/**
 * Tells the controls which look to draw. `initial` and `initialGlass` are what the server read from the cookies, so
 * the first paint already has the right ones.
 */
export function LookProvider({ initial, initialGlass, children }: { initial: Look; initialGlass: GlassSettings; children: ReactNode }) {
  const saved = useLook();
  const look = saved ?? initial;
  const [settings, setSettings] = useState(initialGlass);
  const change = useCallback((next: GlassSettings) => {
    setSettings(next);
    document.cookie = `${GLASS_COOKIE}=${encodeURIComponent(JSON.stringify(next))}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
  }, []);
  const value = useMemo(() => ({ settings, change }), [settings, change]);
  useEffect(() => saveLookCookie(readLook()), []);
  return (
    <LookContext.Provider value={look}>
      <Settings.Provider value={value}>
        {look === "glass" ? <GlassTuning settings={settings} /> : null}
        {/* Mounted in every look, so choosing another keeps the page it is chosen on. */}
        <GlassSurfaceProvider surface={settings.surface}>
          <TooltipProvider delay={400}>{children}</TooltipProvider>
        </GlassSurfaceProvider>
        {look === "shadcn" ? <Toaster /> : null}
      </Settings.Provider>
    </LookContext.Provider>
  );
}

/** True where controls are the Liquid Glass kit's. */
export function useGlass(): boolean {
  return useContext(LookContext) === "glass";
}

/** The tint a piece of clear glass is given: Liquid's own. Hybrid and Frosted have a tone, so they are used as they come. */
export function useClearTint(): number | undefined {
  return hasFace(useContext(Settings).settings.surface) ? undefined : CLEAR_TINT;
}

/** True where controls are shadcn/ui's. */
export function useShadcn(): boolean {
  return useContext(LookContext) === "shadcn";
}

/** How the glass is drawn, and the way to change it. */
export function useGlassSettings() {
  return useContext(Settings);
}

/** For a component the server renders too: all are given, the browser's look picks one. Without a `glass` it is Classic's. */
export function InLook({ classic, glass, shadcn }: { classic: ReactNode; glass?: ReactNode; shadcn: ReactNode }) {
  const look = useContext(LookContext);
  if (look === "shadcn") return shadcn;
  return look === "glass" && glass !== undefined ? glass : classic;
}

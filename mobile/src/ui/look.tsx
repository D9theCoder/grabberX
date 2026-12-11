import { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AccessibilityInfo, Platform } from "react-native";
import { STANDARD_GLASS } from "../core/glass-settings";
import type { GlassSettings } from "../core/glass-settings";
import { titleCase } from "../core/look";
import type { Look } from "../core/look";
import { loadGlass, loadLook, saveGlass, saveLook } from "../state/look-storage";

interface LookValue {
  look: Look;
  glass: boolean;
  setLook: (look: Look) => void;
  setGlassSettings: (settings: GlassSettings) => void;
  /** The system asks for surfaces that nothing shows through. */
  solid: boolean;
  /** The system asks for less motion. */
  still: boolean;
}

const LookContext = createContext<LookValue>({
  look: "classic",
  glass: false,
  setLook: () => {},
  setGlassSettings: () => {},
  solid: false,
  still: false,
});

// Apart from the look: dragging a slider changes these many times a second, and only the glass needs to hear it.
const GlassContext = createContext<GlassSettings>(STANDARD_GLASS);

export const useLook = () => use(LookContext);

/** How the glass is drawn in Liquid Glass. */
export const useGlassSettings = () => use(GlassContext);

const asWritten = (text: string) => text;

/** How a section's heading is capitalized: title case in Liquid Glass. */
export const useHeadingCase = () => (useLook().glass ? titleCase : asWritten);

const SAVE_AFTER_MS = 300;

export function LookProvider({ children }: { children: ReactNode }) {
  // Read before the first frame, so the app never shows one look and then the other.
  const [look, setState] = useState<Look>(loadLook);
  const [glassSettings, setGlass] = useState(loadGlass);
  const [solid, setSolid] = useState(false);
  const [still, setStill] = useState(false);
  const saving = useRef<ReturnType<typeof setTimeout>>(undefined);

  const setLook = useCallback((next: Look) => {
    setState(next);
    saveLook(next);
  }, []);

  const setGlassSettings = useCallback((next: GlassSettings) => {
    setGlass(next);
    clearTimeout(saving.current);
    saving.current = setTimeout(() => saveGlass(next), SAVE_AFTER_MS);
  }, []);

  useEffect(() => {
    // Android has no "reduce transparency" an app can read; high contrast text is the setting that asks for the same.
    const android = Platform.OS === "android";
    void (android ? AccessibilityInfo.isHighTextContrastEnabled() : AccessibilityInfo.isReduceTransparencyEnabled()).then(setSolid, () => {});
    void AccessibilityInfo.isReduceMotionEnabled().then(setStill, () => {});
    const subscriptions = [
      AccessibilityInfo.addEventListener(android ? "highTextContrastChanged" : "reduceTransparencyChanged", setSolid),
      AccessibilityInfo.addEventListener("reduceMotionChanged", setStill),
    ];
    return () => subscriptions.forEach((subscription) => subscription.remove());
  }, []);

  const value = useMemo(
    () => ({ look, glass: look === "glass", setLook, setGlassSettings, solid, still }),
    [look, setLook, setGlassSettings, solid, still],
  );
  return (
    <LookContext value={value}>
      <GlassContext value={glassSettings}>{children}</GlassContext>
    </LookContext>
  );
}

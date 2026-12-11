import { createContext, use, useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { AccessibilityInfo, Platform } from "react-native";
import { titleCase } from "../core/look";
import type { Look } from "../core/look";
import { loadLook, saveLook } from "../state/look-storage";

interface LookValue {
  look: Look;
  glass: boolean;
  setLook: (look: Look) => void;
  /** The system asks for surfaces that nothing shows through. */
  solid: boolean;
  /** The system asks for less motion. */
  still: boolean;
}

const LookContext = createContext<LookValue>({ look: "classic", glass: false, setLook: () => {}, solid: false, still: false });

export const useLook = () => use(LookContext);

const asWritten = (text: string) => text;

/** How a section's heading is capitalized: title case in Liquid Glass. */
export const useHeadingCase = () => (useLook().glass ? titleCase : asWritten);

export function LookProvider({ children }: { children: ReactNode }) {
  // Read before the first frame, so the app never shows one look and then the other.
  const [look, setState] = useState<Look>(loadLook);
  const [solid, setSolid] = useState(false);
  const [still, setStill] = useState(false);

  const setLook = useCallback((next: Look) => {
    setState(next);
    saveLook(next);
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

  const value = useMemo(() => ({ look, glass: look === "glass", setLook, solid, still }), [look, setLook, solid, still]);
  return <LookContext value={value}>{children}</LookContext>;
}

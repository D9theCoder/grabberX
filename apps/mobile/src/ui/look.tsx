import { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AccessibilityInfo, AppState, Platform } from "react-native";
import { dynamicColors } from "../../modules/system";
import { STANDARD_GLASS } from "../core/glass-settings";
import type { GlassSettings } from "../core/glass-settings";
import { titleCase } from "../core/look";
import type { Look } from "../core/look";
import { BRAND_PALETTES, materialScheme, palettesFromAndroid, rolesFromAndroid } from "../core/material-color";
import type { MaterialScheme, Palettes } from "../core/material-color";
import { loadGlass, loadLook, saveGlass, saveLook } from "../state/storage";

interface LookValue {
  look: Look;
  glass: boolean;
  /** Material 3, Android's own design (docs/DESIGN.md §8.3). */
  material: boolean;
  setLook: (look: Look) => void;
  setGlassSettings: (changes: Partial<GlassSettings>) => void;
  /** The system asks for surfaces that nothing shows through. */
  solid: boolean;
  /** The system asks for less motion. */
  still: boolean;
}

export const LookContext = createContext<LookValue>({
  look: "classic",
  glass: false,
  material: false,
  setLook: () => {},
  setGlassSettings: () => {},
  solid: false,
  still: false,
});

// Apart from the look: dragging a slider changes these many times a second, and only the glass needs to hear it.
const GlassContext = createContext<GlassSettings>(STANDARD_GLASS);

// Apart from the rest of those: it changes what is drawn around the glass, which must not be drawn anew for each step of a slider.
const SurfaceContext = createContext<GlassSettings["surface"]>(STANDARD_GLASS.surface);

export const useLook = () => use(LookContext);

export interface MaterialSchemes {
  light: MaterialScheme;
  dark: MaterialScheme;
  /** The colors are the phone's own, made from its wallpaper. */
  dynamic: boolean;
}

const brandSchemes: MaterialSchemes = { light: materialScheme(BRAND_PALETTES, false), dark: materialScheme(BRAND_PALETTES, true), dynamic: false };

const MaterialContext = createContext<MaterialSchemes>(brandSchemes);

/** Material 3's color roles in both themes: the wallpaper's on Android 12 and later, grabberX's blue before. */
export const useMaterialSchemes = () => use(MaterialContext);

/** The phone's dynamic colors, as a key that changes only when they do, so the schemes are worked out once. */
function readDynamic(): string {
  const colors = dynamicColors();
  const palettes = palettesFromAndroid(colors);
  return palettes ? JSON.stringify({ palettes, light: rolesFromAndroid(colors, false), dark: rolesFromAndroid(colors, true) }) : "";
}

interface Dynamic {
  palettes: Palettes;
  light: Partial<MaterialScheme>;
  dark: Partial<MaterialScheme>;
}

/** How the glass is drawn in Liquid Glass. */
export const useGlassSettings = () => use(GlassContext);

/** The glass type of Settings → Glass. */
export const useGlassSurface = () => use(SurfaceContext);

const asWritten = (text: string) => text;

/** How a section's heading is capitalized: title case in Liquid Glass, as written elsewhere (Material uses sentence case). */
export const useHeadingCase = () => (useLook().glass ? titleCase : asWritten);

const SAVE_AFTER_MS = 300;

export function LookProvider({ children }: { children: ReactNode }) {
  // Read before the first frame, so the app never shows one look and then the other.
  const [look, setState] = useState<Look>(loadLook);
  // Only Liquid Glass draws with glass settings on the first frame; other looks load saved tuning after mount.
  const [glassSettings, setGlass] = useState<GlassSettings>(() => (look === "glass" ? loadGlass() : STANDARD_GLASS));
  const [solid, setSolid] = useState(false);
  const [still, setStill] = useState(false);
  const material = look === "material";
  // Read only for the look that uses them; a new wallpaper shows when the app is next brought back.
  const [dynamic, setDynamic] = useState(() => (material ? readDynamic() : ""));
  const dynamicInitial = useRef(material);
  const glassLoaded = useRef(look === "glass");
  const glassSet = useRef(glassSettings);
  const saving = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    if (glassLoaded.current) return;
    glassLoaded.current = true;
    setGlass((glassSet.current = loadGlass()));
  }, []);

  const setLook = useCallback((next: Look) => {
    if (next === "glass" && !glassLoaded.current) {
      glassLoaded.current = true;
      setGlass((glassSet.current = loadGlass()));
    }
    setState(next);
    saveLook(next);
  }, []);

  const setGlassSettings = useCallback((changes: Partial<GlassSettings>) => {
    glassLoaded.current = true;
    // Over what was set last, not over what is drawn: on a busy phone a second choice can come before the first is drawn.
    const next = { ...glassSet.current, ...changes };
    glassSet.current = next;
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

  useEffect(() => {
    if (!material) return;
    // Skip repeating the synchronous read that useState just did on mount.
    if (dynamicInitial.current) dynamicInitial.current = false;
    else setDynamic(readDynamic());
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") setDynamic(readDynamic());
    });
    return () => subscription.remove();
  }, [material]);

  const schemes = useMemo<MaterialSchemes>(() => {
    if (!dynamic) return brandSchemes;
    // Android 14's own roles where it has them, the roles worked out from its palettes elsewhere.
    const { palettes, light, dark } = JSON.parse(dynamic) as Dynamic;
    return { light: { ...materialScheme(palettes, false), ...light }, dark: { ...materialScheme(palettes, true), ...dark }, dynamic: true };
  }, [dynamic]);

  const value = useMemo(
    () => ({ look, glass: look === "glass", material, setLook, setGlassSettings, solid, still }),
    [look, material, setLook, setGlassSettings, solid, still],
  );
  return (
    <LookContext value={value}>
      <MaterialContext value={schemes}>
        <SurfaceContext value={glassSettings.surface}>
          <GlassContext value={glassSettings}>{children}</GlassContext>
        </SurfaceContext>
      </MaterialContext>
    </LookContext>
  );
}

import { createContext, use } from "react";
import { useColorScheme } from "react-native";
import type { TextStyle } from "react-native";
import { withAlpha } from "../core/material-color";
import type { MaterialScheme } from "../core/material-color";
import { useLook, useMaterialSchemes } from "./look";

// The PC app's colors (`src/app/globals.css`), light and dark.
const light = {
  paper: "#f7f7f9",
  surface: "#ffffff",
  sunken: "#eeeef2",
  line: "rgba(0,0,0,0.09)",
  ink: "#1d1d1f",
  ink2: "#6a6a6f",
  ink3: "#aeaeb2",
  /** Under a row while a finger is on it: the ink at 6 %. */
  pressed: "rgba(29,29,31,0.06)",
  accent: "#006ad4",
  solid: "#006ad4",
  onAccent: "#ffffff",
  danger: "#d70015",
  warn: "#9a5b00",
  /** The chosen part of a segmented control. */
  segment: "#ffffff",
  fill: "rgba(118,118,128,0.1)",
  /** The track of a switch that is off. */
  switchOff: "rgba(118,118,128,0.24)",
  /** A quiet button on a page in Liquid Glass (`button` on the PC), and a field there. */
  button: "rgba(118,118,128,0.16)",
  field: "#ffffff",
};

export type Colors = typeof light;

const dark: Colors = {
  paper: "#1c1c1e",
  surface: "#323234",
  sunken: "#262628",
  line: "rgba(255,255,255,0.1)",
  ink: "#f5f5f7",
  ink2: "#a1a1a6",
  ink3: "#6e6e73",
  pressed: "rgba(245,245,247,0.06)",
  /** Words and marks. A filled button is `solid`, dark enough for white words. */
  accent: "#4da3ff",
  solid: "#0a6fe0",
  onAccent: "#ffffff",
  danger: "#ff453a",
  warn: "#ff9f0a",
  segment: "#636366",
  fill: "rgba(118,118,128,0.24)",
  switchOff: "rgba(118,118,128,0.36)",
  button: "rgba(118,118,128,0.32)",
  field: "rgba(118,118,128,0.24)",
};

/** Behind the viewer in either theme. */
export const STAGE = "#0e0e0e";
export const ON_STAGE = "#fcfcfc";

/** Set on what lies on the viewer's stage, which takes the dark colors in either theme. */
export const OnStage = createContext(false);

/** Material 3's roles in the app's names: the page is the surface, a group its container, the accent primary. */
function materialColors(scheme: MaterialScheme, darkTheme: boolean): Colors {
  return {
    paper: scheme.surface,
    surface: scheme.surfaceContainerHigh,
    sunken: scheme.surfaceContainer,
    line: scheme.outlineVariant,
    ink: scheme.onSurface,
    ink2: scheme.onSurfaceVariant,
    // Material's disabled content: the text color at 38 %.
    ink3: withAlpha(scheme.onSurface, 0.38),
    pressed: withAlpha(scheme.onSurface, 0.06),
    accent: scheme.primary,
    solid: scheme.primary,
    onAccent: scheme.onPrimary,
    danger: scheme.error,
    warn: darkTheme ? dark.warn : light.warn,
    segment: scheme.secondaryContainer,
    fill: scheme.surfaceContainerHighest,
    switchOff: scheme.surfaceContainerHighest,
    button: scheme.secondaryContainer,
    field: scheme.surfaceContainerHighest,
  };
}

const materialCache = new WeakMap<MaterialScheme, Colors>();

export function useColors(): Colors {
  const scheme = useColorScheme();
  const darkTheme = use(OnStage) || scheme === "dark";
  const { material } = useLook();
  const schemes = useMaterialSchemes();
  if (!material) return darkTheme ? dark : light;
  const roles = darkTheme ? schemes.dark : schemes.light;
  let colors = materialCache.get(roles);
  if (!colors) {
    colors = materialColors(roles, darkTheme);
    materialCache.set(roles, colors);
  }
  return colors;
}

/** All of Material 3's roles for where this is drawn (the viewer's stage takes the dark ones), for Material's own parts. */
export function useMaterial(): MaterialScheme {
  const scheme = useColorScheme();
  const schemes = useMaterialSchemes();
  return use(OnStage) || scheme === "dark" ? schemes.dark : schemes.light;
}

// The phone's type scale.
export const type = {
  display: { fontSize: 32, lineHeight: 38, fontWeight: "700", letterSpacing: -0.7 },
  title: { fontSize: 18, lineHeight: 24, fontWeight: "600", letterSpacing: -0.2 },
  body: { fontSize: 16, lineHeight: 22 },
  label: { fontSize: 15, lineHeight: 20, fontWeight: "500" },
  small: { fontSize: 13, lineHeight: 18 },
} satisfies Record<string, TextStyle>;

/**
 * Material 3's type scale (m3.material.io/styles/typography), in Roboto, the phone's own face. The Material look draws
 * each step of the phone's scale above in the Material role it stands for: see `materialText`.
 */
export const materialType = {
  headlineMedium: { fontSize: 28, lineHeight: 36, fontWeight: "400", letterSpacing: 0 },
  headlineSmall: { fontSize: 24, lineHeight: 32, fontWeight: "500", letterSpacing: 0 },
  titleLarge: { fontSize: 22, lineHeight: 28, fontWeight: "400", letterSpacing: 0 },
  titleMedium: { fontSize: 16, lineHeight: 24, fontWeight: "500", letterSpacing: 0.15 },
  titleSmall: { fontSize: 14, lineHeight: 20, fontWeight: "500", letterSpacing: 0.1 },
  bodyLarge: { fontSize: 16, lineHeight: 24, fontWeight: "400", letterSpacing: 0.5 },
  bodyMedium: { fontSize: 14, lineHeight: 20, fontWeight: "400", letterSpacing: 0.25 },
  bodySmall: { fontSize: 12, lineHeight: 16, fontWeight: "400", letterSpacing: 0.4 },
  labelLarge: { fontSize: 14, lineHeight: 20, fontWeight: "500", letterSpacing: 0.1 },
  labelMediumEmphasized: { fontSize: 12, lineHeight: 16, fontWeight: "700", letterSpacing: 0.5 },
  labelMedium: { fontSize: 12, lineHeight: 16, fontWeight: "500", letterSpacing: 0.5 },
  labelSmall: { fontSize: 11, lineHeight: 16, fontWeight: "500", letterSpacing: 0.5 },
} satisfies Record<string, TextStyle>;

/** The least a finger has to hit, Android's own number. */
export const TOUCH = 48;
/** How much of that is drawn, where a control has a shape. The rest is `hitSlop`. */
export const SEEN = 44;

export const radius = { small: 8, medium: 10, large: 14 };

export const space = { tight: 4, small: 8, medium: 12, screen: 16, section: 20 };

/** Heights of the bars every screen shares, without the phone's own insets. */
export const bars = { header: 52, tabs: 56, floatingTabs: 62, materialHeader: 64, materialTabs: 64 };

/**
 * What differs between the looks in size and roundness. In Liquid Glass a control inside a box takes the box's
 * radius less the gap between them, so their corners stay concentric. Material 3 takes its shape scale: rows in a
 * group are 56 dp list items, a group's outer corners are extra large less a step (Android's own settings), buttons
 * are fully round, text fields extra small, cards and covers large.
 */
const shapes = {
  classic: {
    group: 12,
    row: TOUCH + 4,
    rowPadding: 14,
    button: radius.large,
    field: radius.medium,
    segment: radius.small,
    input: radius.small,
    cover: radius.medium,
    badge: radius.small,
  },
  glass: {
    group: 26,
    row: 56,
    rowPadding: 18,
    button: 25,
    field: 26,
    segment: 20,
    input: 18,
    cover: 22,
    badge: 9,
  },
  material: {
    group: 24,
    row: 56,
    rowPadding: 16,
    button: 20,
    field: 12,
    segment: 20,
    input: 4,
    cover: 16,
    badge: 8,
  },
};

/** The inner corners of the rows of a Material group, which stand apart from each other by a small gap, and those of a row under the finger. */
export const MATERIAL_ROW_CORNER = 4;
export const MATERIAL_ROW_PRESSED = 16;

export function useShape() {
  return shapes[useLook().look];
}

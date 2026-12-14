import { createContext, use } from "react";
import { useColorScheme } from "react-native";
import type { TextStyle } from "react-native";
import { useLook } from "./look";

// The PC app's colors (`src/app/globals.css`), light and dark.
const light = {
  paper: "#ffffff",
  surface: "#ffffff",
  sunken: "#f5f5f7",
  line: "rgba(0,0,0,0.09)",
  ink: "#1d1d1f",
  ink2: "#6e6e73",
  ink3: "#aeaeb2",
  accent: "#0071e3",
  onAccent: "#ffffff",
  danger: "#d70015",
  warn: "#9a5b00",
  /** The chosen part of a segmented control. */
  segment: "#ffffff",
  fill: "rgba(118,118,128,0.1)",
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
  accent: "#0a84ff",
  onAccent: "#ffffff",
  danger: "#ff453a",
  warn: "#ff9f0a",
  segment: "#636366",
  fill: "rgba(118,118,128,0.24)",
};

/** Behind the viewer in either theme. */
export const STAGE = "#0e0e0e";
export const ON_STAGE = "#fcfcfc";

/** Set on what lies on the viewer's stage, which takes the dark colors in either theme. */
export const OnStage = createContext(false);

export function useColors(): Colors {
  const scheme = useColorScheme();
  return use(OnStage) || scheme === "dark" ? dark : light;
}

// The phone's type scale.
export const type = {
  display: { fontSize: 32, lineHeight: 38, fontWeight: "700", letterSpacing: -0.7 },
  title: { fontSize: 18, lineHeight: 24, fontWeight: "600", letterSpacing: -0.2 },
  body: { fontSize: 16, lineHeight: 22 },
  label: { fontSize: 15, lineHeight: 20, fontWeight: "500" },
  small: { fontSize: 13, lineHeight: 18 },
} satisfies Record<string, TextStyle>;

export const TOUCH = 44;

export const radius = { small: 8, medium: 10, large: 14 };

export const space = { tight: 4, small: 8, medium: 12, screen: 16, section: 20 };

/** Heights of the bars every screen shares, without the phone's own insets. */
export const bars = { header: 52, tabs: 56, floatingTabs: 62 };

/**
 * What differs between the two looks in size and roundness. In Liquid Glass a control inside a box takes the box's
 * radius less the gap between them, so their corners stay concentric.
 */
const shapes = {
  classic: {
    group: radius.medium,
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
};

export function useShape() {
  return shapes[useLook().look];
}

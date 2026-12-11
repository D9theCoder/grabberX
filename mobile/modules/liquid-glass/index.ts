import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ComponentType } from "react";
import { View } from "react-native";
import type { ViewProps } from "react-native";

export type GlassBackdropProps = ViewProps & {
  /** Off, it is a plain view that records nothing. */
  active?: boolean;
};

export type GlassSurfaceProps = ViewProps & {
  cornerRadius: number;
  /** `regular` for controls, `clear` over photos and video, `frosted` for menus, sheets and other surfaces. */
  variant: "regular" | "clear" | "frosted";
  dark: boolean;
  /** From `processColor`. Replaces the glass colour by `tintStrength` (0 to 1). */
  tintColor?: number | null;
  tintStrength?: number;
  shadow?: boolean;
  /** The settings of Settings → Glass, in the PC's units: percentages, and `blur` in px. */
  transparency: number;
  blur: number;
  bend: number;
  bendStyle: "rim" | "bezel" | "radial";
  fringe: number;
  magnify: number;
  saturation: number;
  shine: number;
  shadowStrength: number;
  /** Lights up where it is pressed. `touchX`/`touchY` are where the finger came down, in window coordinates. */
  interactive?: boolean;
  pressed?: boolean;
  touchX?: number;
  touchY?: number;
};

// Absent anywhere but in the Android build, where the views are plain ones.
const native = requireOptionalNativeModule("GrabberxGlass") !== null;

export const GlassBackdropView: ComponentType<GlassBackdropProps> = native
  ? requireNativeView<GlassBackdropProps>("GrabberxGlass", "GlassBackdropView")
  : View;

export const GlassSurfaceView: ComponentType<GlassSurfaceProps> | null = native
  ? requireNativeView<GlassSurfaceProps>("GrabberxGlass", "GlassSurfaceView")
  : null;

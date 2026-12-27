import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ComponentType } from "react";
import { Platform, View } from "react-native";
import type { NativeSyntheticEvent, ViewProps } from "react-native";

export type GlassBackdropProps = ViewProps & {
  /** Off, it is a plain view that records nothing. */
  active?: boolean;
  /** Seen only by the glass beside it in the same control, as a switch's track is by its knob. Set it on any backdrop that scrolls. */
  local?: boolean;
  /** The labels a lens track paints into its lens: recorded and never drawn on screen. */
  ghost?: "back" | "front";
};

export type GlassSurfaceProps = ViewProps & {
  cornerRadius: number;
  /** `regular` for controls, `clear` over photos and video, `frosted` for floating fields, `panel` for menus, sheets and other boxes of content: frost with no lens. */
  variant: "regular" | "clear" | "frosted" | "panel";
  dark: boolean;
  /** From `processColor`. Replaces the glass colour by `tintStrength` (0 to 1). */
  tintColor?: number | null;
  tintStrength?: number;
  /**
   * What shows where nothing is drawn behind the glass: the colour the control sits on. Without `lens` it says that the
   * glass lies on a page, and is all that it looks at.
   */
  ground?: number | null;
  shadow?: boolean;
  /** Hybrid glass (GlassFace.kt) in place of Liquid. A lens never is. */
  hybrid?: boolean;
  /** With `hybrid`: the quieter, milkier Frosted glass. */
  frosted?: boolean;
  /** Hybrid: a panel on its way from the glass of the control it grows out of (0), `restHeight` dp tall, to its own (1). */
  grown?: number;
  /**
   * A menu on its way out of its control: its glass as a box in a view that stays where the menu will rest, dp from the view's middle.
   * `emerged` is how far it stands out, 0 to 1, and its shadow with it.
   */
  shapeX?: number;
  shapeY?: number;
  shapeWidth?: number;
  shapeHeight?: number;
  emerged?: number;
  /** That control, whose own glass is left to it, and the neck between them: `neckWidth` to either side, `neckSoft` deep, and by `neckFade` on the menu's side only. */
  hostX?: number;
  hostY?: number;
  hostWidth?: number;
  hostHeight?: number;
  neckWidth?: number;
  neckSoft?: number;
  neckFade?: number;
  /** Hybrid: it stands off the page, as a tab bar does, and casts a deeper shadow. */
  floating?: boolean;
  /** Hybrid: how blurred what shows through is, and how far in from the rim the bend reaches. Percentages. */
  frost?: number;
  edge?: number;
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
  /** Flashes where it is pressed (GLOW), and stacks up to three presses' worth on quick taps. */
  glows?: boolean;
  /** The rim light leans towards the finger while it is down (CURSOR_LIGHT). */
  leans?: boolean;
  /** That light comes from the side the phone is leaned to (TiltLight.kt), and `sheen` of a soft one over the glass, 0 to 1. Android 13 and later. */
  tilts?: boolean;
  sheen?: number;
  /** A white pill at rest that turns to clear glass while `pressed` (the PC's switch knob and slider thumb). */
  lens?: boolean;
  /** The lens of a track that is glass itself (`GlassTrackProps`): clear from the start, and not there at rest. */
  overGlass?: boolean;
  /** The resting pill of a lens laid out at its full size, dp: it grows from this to the view as it opens. */
  restWidth?: number;
  restHeight?: number;
  /** Each change lights a choice made on it, around `touchX`/`touchY`, sized by the control `choiceHeight` dp tall. */
  choice?: number;
  choiceHeight?: number;
  /** A droplet that pinches off the trailing end (1) or melts back in (0), `dropSize` dp across; the body leaves `bodyInset` dp for it. */
  drop?: number;
  dropSize?: number;
  bodyInset?: number;
  /** Reduced motion: no spring moves. */
  still?: boolean;
  /** Glass of one group melts into its neighbours when they come close (COHESION), while `merge` is on. */
  group?: string;
  merge?: boolean;
};

/** A pressed button: it swells, wobbles and follows the finger natively; the glass among its children lights up. */
export type GlassPressProps = ViewProps & {
  /** Off, it only lights up. */
  stretch?: boolean;
  pull?: boolean;
  still?: boolean;
  /** Each change has it swell and let go once, as if a pointer passed over it. */
  nods?: number;
};

export type GlassTrackProps = ViewProps & {
  /** The options as left and width pairs, dp from the track's left. */
  spots: number[];
  index: number;
  optionTop: number;
  optionHeight: number;
  /** Corners of the lens, dp; negative for a pill. */
  pillRadius?: number;
  /** The colour of the flat pill that stays on the chosen option while glass is away from it. */
  highlight?: number | null;
  /** The track is Hybrid glass: `highlight` lies beneath the labels, and the lens is there only while it moves or is held. */
  overGlass?: boolean;
  /** What the track lies on and its own fill, painted under the labels the lens looks at. */
  under?: number | null;
  fill?: number | null;
  fillRadius?: number;
  fillOutset?: number;
  /** Off, the lens can't be held or dragged. */
  dragging?: boolean;
  lit?: boolean;
  still?: boolean;
  /** A drag let go on another option. */
  onPick?: (event: NativeSyntheticEvent<{ index: number }>) => void;
};

/** The soft light of a leaned phone on a face that is solid, such as a dialog's. */
export type GlassSheenProps = ViewProps & { cornerRadius: number; dark: boolean; sheen: number };

/** The page behind it out of focus: sharp at the bottom of the view, softer towards the top. */
export type GlassEdgeProps = ViewProps & {
  /** Deviation of the blur at the top, dp. */
  blur: number;
};

// Absent anywhere but in the Android build, where the views are plain ones.
const native = requireOptionalNativeModule("GrabberxGlass");

function view<Props>(name: string): ComponentType<Props> | null {
  return native ? requireNativeView<Props>("GrabberxGlass", name) : null;
}

export const GlassBackdropView: ComponentType<GlassBackdropProps> = view<GlassBackdropProps>("GlassBackdropView") ?? View;
export const GlassSurfaceView = view<GlassSurfaceProps>("GlassSurfaceView");
/** Null before Android 12, which can't blur what a view draws. */
export const GlassEdgeView = Number(Platform.Version) >= 31 ? view<GlassEdgeProps>("GlassEdgeView") : null;
export const GlassSheenView = view<GlassSheenProps>("GlassSheenView");
export const GlassPressView = view<GlassPressProps>("GlassPressView");
export const GlassTrackView = view<GlassTrackProps>("GlassTrackView");

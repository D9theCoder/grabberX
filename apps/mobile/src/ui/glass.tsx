import { createContext, use, useId } from "react";
import type { ReactNode } from "react";
import { Platform, processColor, StyleSheet, useColorScheme, View } from "react-native";
import type { StyleProp, ViewProps, ViewStyle } from "react-native";
import Animated, { useAnimatedProps, useAnimatedStyle } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import { GlassBackdropView, GlassPressView, GlassSheenView, GlassSurfaceView } from "../../modules/liquid-glass";
import type { GlassBackdropProps } from "../../modules/liquid-glass";
import { glassMaterial, hasFace, SHEEN, sheenOf } from "../core/glass-settings";
import type { Rect } from "../core/look";
import { smallness } from "../core/menu-motion";
import type { SwellShape } from "../core/menu-motion";
import { InAnchor } from "./anchor";
import { useGlassSettings, useGlassSurface, useLook } from "./look";

/**
 * What the glass in front of it shows. Android glass can't see behind itself, so the glass must be drawn after the
 * backdrop and never inside it. Only `active` backdrops record anything.
 */
export function Backdrop(props: GlassBackdropProps) {
  return <GlassBackdropView {...props} />;
}

/** Whether the native glass draws here; without it (Expo Go, high contrast) glass is a flat fill. */
export function useRealGlass(): boolean {
  const { solid } = useLook();
  return !solid && GlassSurfaceView !== null;
}

/** Whether the glass that is drawn is Hybrid, or Frosted, which is built like it (Settings → Glass → Glass type). It is the PC's own everywhere. */
export function useHybrid(): boolean {
  const { glass } = useLook();
  const real = useRealGlass();
  const surface = useGlassSurface();
  return glass && real && hasFace(surface);
}

/** A colour as 0 to 1 channels and alpha, over `ground`. */
function channels(color: string, ground = [1, 1, 1]): number[] {
  const value = processColor(color) as number;
  const alpha = (value >>> 24) / 255;
  return [(value >>> 16) & 255, (value >>> 8) & 255, value & 255].map((part, i) => (part / 255) * alpha + ground[i]! * (1 - alpha));
}

const luminance = (rgb: number[]) => {
  const [r, g, b] = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};

/**
 * The colour a label takes beneath a clear lens: the chosen one, where it reads on the track at least as well as the
 * label's own (glass-lens.tsx).
 */
export function throughColor(own: string, chosen: string, track: string, ground: string): string {
  const base = channels(ground);
  const under = channels(track, base);
  const reads = (color: string) => {
    const a = luminance(channels(color, under));
    const b = luminance(under);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };
  return reads(chosen) >= reads(own) ? chosen : own;
}

/** The glass of buttons in one row or capsule, which melt into each other when they come close (COHESION). */
const GlassGroup = createContext<string | undefined>(undefined);

/** Gives the control glass inside it one group of its own: pulled or swelling into a neighbour, they melt together. */
export function GlassRow({ children }: { children: ReactNode }) {
  const id = useId();
  return <GlassGroup value={id}>{children}</GlassGroup>;
}

/** The colour of the page that glass scrolls with, for the tools at the head of a grid or a list. */
const PageGround = createContext<string | undefined>(undefined);

/** Around glass that lies in a page and scrolls with it: it can't look through the page that holds it, so it shows the page's colour. */
export function GlassOnPage({ ground, children }: { ground: string; children: ReactNode }) {
  return <PageGround value={ground}>{children}</PageGround>;
}

type GlassProps = ViewProps & {
  radius: number;
  clear?: boolean;
  surface?: boolean;
  panel?: boolean;
  control?: boolean;
  shadow?: boolean;
  /** Hybrid: it stands off the page, as the tab bar does, and casts a deeper shadow. */
  floating?: boolean;
  /** A colour of this piece's own, over the one in Settings. `strength` is from 0 to 1. */
  tint?: { color: string; strength: number };
  /** A white pill at rest that turns to a clear lens while `pressed`. Its owner handles the touches. */
  lens?: boolean;
  /** The resting size of a lens whose view is laid out at its open size. */
  rest?: { width: number; height: number };
  /** The colour a lens on a page sits on. */
  ground?: string;
  pressed?: boolean;
  /** Where the finger is, dp in the window, for the light of `pressed`. */
  touch?: { x: number; y: number };
  /** A droplet at the trailing end: out (1) or in (0), `size` dp across, `room` dp left free for it. */
  drop?: { out: number; size: number; room: number };
  /** Off: it stays where it is under a finger (PULL), as `pull={false}` on the PC. */
  pull?: boolean;
};

/**
 * The material of the floating controls in Liquid Glass: it blurs, tints and bends what is behind it, as set in
 * Settings → Glass. `clear` is for glass over photos and video, `surface` for a frosted field that floats, `panel`
 * for a box of content, which only blurs, and `control` for glass that is pressed. With the phone's high contrast text
 * on, it is solid.
 */
export function Glass({ control, ...props }: GlassProps) {
  const { solid } = useLook();
  const page = use(PageGround);
  const Body = solid || !GlassSurfaceView ? SolidGlass : control ? PressedGlass : StillGlass;
  return <Body {...props} ground={props.ground ?? page} />;
}

/**
 * The body of a painted control on a page or in a sheet, which moves as glass does: it swells under the finger, follows it a little and
 * wobbles back (`data-flat` on the PC). Nothing about its look is glass.
 */
export function FlatMotion({ off, style, children }: { off?: boolean; style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const { stretch } = useGlassSettings();
  const { glass, still } = useLook();
  const nods = use(InAnchor)?.nods;
  const nodding = useAnimatedProps(() => ({ nods: nods ? nods.value : 0 }));
  if (!useRealGlass() || !glass || !NoddingView) return <View style={style}>{children}</View>;
  return (
    <NoddingView style={style} stretch={stretch && !off} pull still={still} animatedProps={nodding}>
      {children}
    </NoddingView>
  );
}

function SolidGlass({
  radius,
  clear,
  surface: _surface,
  panel: _panel,
  shadow: _shadow,
  floating: _floating,
  tint,
  lens: _lens,
  rest: _rest,
  ground: _ground,
  pressed: _pressed,
  touch: _touch,
  drop: _drop,
  pull: _pull,
  style,
  ...props
}: GlassProps) {
  const dark = useColorScheme() === "dark";
  const fill = tint && tint.strength >= 1 ? tint.color : clear ? "#1c1c1e" : dark ? "#2c2c2e" : "#ffffff";
  return <View {...props} style={[{ borderRadius: radius, backgroundColor: fill }, style]} />;
}

/** Glass that is only looked at, or whose owner handles the touches itself (a lens). */
function StillGlass({ radius, clear, surface, panel, shadow, floating, tint, lens, rest, ground, pressed, touch, drop, pull: _pull, style, children, ...props }: GlassProps) {
  return (
    <View {...props} style={[{ borderRadius: radius }, style]}>
      <Pane
        radius={radius}
        clear={clear}
        surface={surface}
        panel={panel}
        shadow={shadow}
        floating={floating}
        tint={tint}
        lens={lens}
        rest={rest}
        ground={ground}
        pressed={pressed}
        touch={touch}
        drop={drop}
        interactive={Boolean(pressed !== undefined)}
      />
      {children}
    </View>
  );
}

/**
 * Glass that is pressed: the button swells, wobbles like a drop, lights and flashes where the finger is and follows it
 * a little, all on the native side so a busy screen never drops it.
 */
function PressedGlass({ radius, clear, surface, panel, shadow, floating, tint, ground, drop, pull = true, style, children, ...props }: GlassProps) {
  const { stretch, pointerLight } = useGlassSettings();
  const { still } = useLook();
  const nods = use(InAnchor)?.nods;
  const nodding = useAnimatedProps(() => ({ nods: nods ? nods.value : 0 }));
  if (!NoddingView) return null;
  return (
    <NoddingView {...props} style={style} stretch={stretch} pull={pull} still={still} animatedProps={nodding}>
      <Pane radius={radius} clear={clear} surface={surface} panel={panel} shadow={shadow} floating={floating} tint={tint} ground={ground} interactive={pointerLight} glows drop={drop} grouped />
      {children}
    </NoddingView>
  );
}

const UNTOUCHED = { x: 0, y: 0 };

const colorOf = (color: string | null | undefined) => (color ? (processColor(color) as number) : null);

/** The native glass itself, which lies behind what is drawn on it. */
function Pane({
  radius,
  clear,
  surface,
  panel,
  shadow = true,
  floating,
  tint,
  interactive = false,
  pressed = false,
  touch = UNTOUCHED,
  lens,
  rest,
  ground,
  drop,
  glows,
  grouped,
}: Pick<GlassProps, "radius" | "clear" | "surface" | "panel" | "shadow" | "floating" | "tint" | "lens" | "rest" | "ground" | "pressed" | "touch" | "drop"> & {
  interactive?: boolean;
  glows?: boolean;
  /** Melts into the other control glass of its `GlassRow`. */
  grouped?: boolean;
}) {
  const settings = useGlassSettings();
  const { still } = useLook();
  const group = use(GlassGroup);
  const dark = useColorScheme() === "dark";
  if (!GlassSurfaceView) return null;
  const kind = clear ? "media" : panel ? "panel" : surface ? "surface" : "control";
  const { tint: chosen, ...material } = glassMaterial(settings, kind);
  return (
    <GlassSurfaceView
      {...material}
      style={StyleSheet.absoluteFill}
      cornerRadius={radius}
      dark={Boolean(clear) || dark}
      tintColor={colorOf(tint?.color ?? chosen)}
      tintStrength={tint?.strength ?? 1}
      ground={colorOf(ground)}
      shadow={shadow}
      floating={floating}
      interactive={interactive && settings.pointerLight}
      pressed={pressed}
      touchX={touch.x}
      touchY={touch.y}
      glows={glows}
      leans={settings.pointerLight}
      tilts={settings.tiltLight && !still}
      sheen={SHEEN[sheenOf(kind)]}
      lens={lens}
      restWidth={rest?.width ?? 0}
      restHeight={rest?.height ?? 0}
      drop={drop?.out ?? 0}
      dropSize={drop?.size ?? 0}
      bodyInset={drop?.room ?? 0}
      still={still}
      group={grouped ? group : undefined}
      merge={settings.merge}
    />
  );
}

const SwellSurface = GlassSurfaceView && Animated.createAnimatedComponent(GlassSurfaceView);
const NoddingView = GlassPressView && Animated.createAnimatedComponent(GlassPressView);
/** Android 13 brought the shaders that glass is cut and bent with. */
const CUTS = Platform.OS === "android" && Platform.Version >= 33;

/** Where a choice was made on a surface of glass, dp in the window, and which one it was. */
export interface Choice {
  count: number;
  x: number;
  y: number;
}

/**
 * The glass of a menu that swells out of its control (`core/menu-motion.ts`). The view lies where the menu will rest, at `place`, and
 * `shape` moves inside it, held to the control at `from` by a neck. `from`, `place` and `shape` are in the window's dp. A choice
 * made on it lights around the finger.
 */
export function SwellGlass({
  shape,
  from,
  place,
  choice,
  style,
  dark: onDark,
}: {
  shape: SharedValue<SwellShape>;
  from: Rect;
  place: Rect;
  choice: Choice;
  style?: StyleProp<ViewStyle>;
  /** Dark whatever the phone's theme, as over a photo. */
  dark?: boolean;
}) {
  const settings = useGlassSettings();
  const { still } = useLook();
  const real = useRealGlass();
  const scheme = useColorScheme();
  const dark = onDark || scheme === "dark";
  const middleX = place.x + place.width / 2;
  const middleY = place.y + place.height / 2;
  const swelling = useAnimatedProps(() => ({
    cornerRadius: shape.value.corner,
    shapeX: shape.value.x - middleX,
    shapeY: shape.value.y - middleY,
    shapeWidth: shape.value.width,
    shapeHeight: shape.value.height,
    neckWidth: shape.value.neckWidth,
    neckSoft: shape.value.neckSoft,
    emerged: shape.value.emerged,
  }));
  // Without shaders the glass can't be cut round the control, so it fades in as it leaves it.
  const shown = useAnimatedStyle(() => ({ opacity: real && CUTS ? 1 : shape.value.emerged }));
  if (!real || !SwellSurface) return <Animated.View style={[style, { backgroundColor: dark ? "#2c2c2e" : "#ffffff", borderRadius: shape.value.corner }, shown]} />;
  const { tint, ...material } = glassMaterial(settings, "panel");
  return (
    <SwellSurface
      {...material}
      style={[style, shown]}
      animatedProps={swelling}
      cornerRadius={shape.value.corner}
      hostX={from.x + from.width / 2 - middleX}
      hostY={from.y + from.height / 2 - middleY}
      hostWidth={from.width}
      hostHeight={from.height}
      neckFade={smallness(from)}
      restHeight={from.height}
      dark={dark}
      // Hybrid glass over a photo or video takes no tint, a menu's no more than a button's.
      tintColor={colorOf(onDark && material.hybrid ? null : tint)}
      shadow
      choice={choice.count}
      choiceHeight={from.height}
      touchX={choice.x}
      touchY={choice.y}
      tilts={settings.tiltLight && !still}
      sheen={SHEEN[sheenOf("panel")]}
      still={still}
    />
  );
}

/** The light of a tilted phone on the solid face of a dialog, as faint as on other glass with words on it. */
export function FaceSheen({ radius, style }: { radius: number; style: StyleProp<ViewStyle> }) {
  const { tiltLight, shine } = useGlassSettings();
  const { still } = useLook();
  const real = useRealGlass();
  const dark = useColorScheme() === "dark";
  if (!real || !GlassSheenView || !tiltLight || still) return null;
  return <GlassSheenView style={style} pointerEvents="none" cornerRadius={radius} dark={dark} sheen={(SHEEN.faint * shine) / 100} />;
}

/** The rail of the kit's switch and slider, empty and filled (controls/glass/tokens.ts). Its checkbox has the same blue. */
export const GLASS_BLUE = "#3291ff";
export const useGlassRail = () => ({ off: useColorScheme() === "dark" ? "#34353b" : "#c6c5c9", on: GLASS_BLUE });

/** The lens of a GlassTrackView, which places and opens it natively: here it gets only its look. */
export function TrackLens({ color, overGlass }: { color: string; overGlass?: boolean }) {
  const settings = useGlassSettings();
  const { still } = useLook();
  const dark = useColorScheme() === "dark";
  if (!GlassSurfaceView) return null;
  const { tint: _tint, ...material } = glassMaterial(settings, "control");
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <GlassSurfaceView
        {...material}
        style={StyleSheet.absoluteFill}
        cornerRadius={0}
        dark={dark}
        tintColor={colorOf(color)}
        lens
        overGlass={overGlass}
        leans={false}
        still={still}
        merge={false}
      />
    </View>
  );
}

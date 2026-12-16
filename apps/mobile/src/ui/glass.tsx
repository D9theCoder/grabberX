import { createContext, use, useId } from "react";
import type { ReactNode } from "react";
import { processColor, StyleSheet, useColorScheme, View } from "react-native";
import type { StyleProp, ViewProps, ViewStyle } from "react-native";
import Animated, { useAnimatedProps, useAnimatedStyle } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import { GlassBackdropView, GlassPressView, GlassSurfaceView } from "../../modules/liquid-glass";
import type { GlassBackdropProps } from "../../modules/liquid-glass";
import { glassMaterial } from "../core/glass-settings";
import type { GlassKind } from "../core/glass-settings";
import { useGlassSettings, useLook } from "./look";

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

/** Set inside a glass surface (a sheet, menu or dialog): buttons there are plain, so glass never lies on glass. */
export const InGlass = createContext(false);

/** The glass of buttons in one row or capsule, which melt into each other when they come close (COHESION). */
const GlassGroup = createContext<string | undefined>(undefined);

/** Gives the control glass inside it one group of its own: pulled or swelling into a neighbour, they melt together. */
export function GlassRow({ children }: { children: ReactNode }) {
  const id = useId();
  return <GlassGroup value={id}>{children}</GlassGroup>;
}

type GlassProps = ViewProps & {
  radius: number;
  clear?: boolean;
  surface?: boolean;
  panel?: boolean;
  control?: boolean;
  shadow?: boolean;
  /** A colour of this piece's own, over the one in Settings. `strength` is from 0 to 1. */
  tint?: { color: string; strength: number; edge?: string };
  /** A white pill at rest that turns to a clear lens while `pressed`. Its owner handles the touches. */
  lens?: boolean;
  /** The resting size of a lens whose view is laid out at its open size. */
  rest?: { width: number; height: number };
  /** The colour a lens or a button on a page sits on, shown where nothing is drawn behind it. */
  ground?: string;
  pressed?: boolean;
  /** Where the finger is, dp in the window, for the light of `pressed`. */
  touch?: { x: number; y: number };
  /** A droplet at the trailing end: out (1) or in (0), `size` dp across, `room` dp left free for it. */
  drop?: { out: number; size: number; room: number };
  /** Off: it stays where it is under a finger (PULL), as `pull={false}` on the PC. */
  pull?: boolean;
  /** A disabled button's glass takes no press. */
  inert?: boolean;
  /** Fades pressed glass as one picture: opacity in `style` would cut its shadow at the edges. */
  dim?: number;
};

/**
 * The material of the floating controls in Liquid Glass: it blurs, tints and bends what is behind it, as set in
 * Settings → Glass. `clear` is for glass over photos and video, `surface` for a frosted field that floats, `panel`
 * for a box of content, which only blurs, and `control` for glass that is pressed. With the phone's high contrast text
 * on, it is solid.
 */
export function Glass({ control, ...props }: GlassProps) {
  const { solid } = useLook();
  if (solid || !GlassSurfaceView) return <SolidGlass {...props} />;
  return control ? <PressedGlass {...props} /> : <StillGlass {...props} />;
}

function SolidGlass({
  radius,
  clear,
  surface: _surface,
  panel: _panel,
  shadow: _shadow,
  tint,
  lens: _lens,
  rest: _rest,
  ground: _ground,
  pressed: _pressed,
  touch: _touch,
  drop: _drop,
  pull: _pull,
  inert: _inert,
  dim: _dim,
  style,
  ...props
}: GlassProps) {
  const dark = useColorScheme() === "dark";
  const fill = tint && tint.strength >= 1 ? tint.color : clear ? "#1c1c1e" : dark ? "#2c2c2e" : "#ffffff";
  return <View {...props} style={[{ borderRadius: radius, backgroundColor: fill }, style]} />;
}

/** Glass that is only looked at, or whose owner handles the touches itself (a lens). */
function StillGlass({ radius, clear, surface, panel, shadow, tint, lens, rest, ground, pressed, touch, drop, pull: _pull, inert: _inert, dim: _dim, style, children, ...props }: GlassProps) {
  return (
    <View {...props} style={[{ borderRadius: radius }, style]}>
      <Pane
        radius={radius}
        clear={clear}
        surface={surface}
        panel={panel}
        shadow={shadow}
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
function PressedGlass({ radius, clear, surface, panel, shadow, tint, ground, drop, pull = true, inert, style, children, ...props }: GlassProps) {
  const { stretch, pointerLight } = useGlassSettings();
  const { still } = useLook();
  if (!GlassPressView) return null;
  return (
    <GlassPressView {...props} style={style} stretch={stretch} pull={pull} still={still} inert={inert}>
      <Pane radius={radius} clear={clear} surface={surface} panel={panel} shadow={shadow} tint={tint} ground={ground} interactive={pointerLight} glows drop={drop} grouped />
      {children}
    </GlassPressView>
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
}: Pick<GlassProps, "radius" | "clear" | "surface" | "panel" | "shadow" | "tint" | "lens" | "rest" | "ground" | "pressed" | "touch" | "drop"> & {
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
  const { tint: chosen, ...material } = glassMaterial(settings, clear ? "media" : panel ? "panel" : surface ? "surface" : "control");
  return (
    <GlassSurfaceView
      {...material}
      style={StyleSheet.absoluteFill}
      cornerRadius={radius}
      dark={Boolean(clear) || dark}
      tintColor={colorOf(tint?.color ?? chosen)}
      tintEdge={colorOf(tint?.edge)}
      tintStrength={tint?.strength ?? 1}
      ground={colorOf(ground)}
      shadow={shadow}
      interactive={interactive && settings.pointerLight}
      pressed={pressed}
      touchX={touch.x}
      touchY={touch.y}
      glows={glows}
      leans={settings.pointerLight}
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

const MorphSurface = GlassSurfaceView && Animated.createAnimatedComponent(GlassSurfaceView);

/** Where a choice was made on a surface of glass, dp in the window, and which one it was. */
export interface Choice {
  count: number;
  x: number;
  y: number;
}

/**
 * The glass of a surface that grows out of a control: its corners follow `corner` on the UI thread, and a choice made
 * on it lights around the finger, the light sized by the control, `control` dp tall.
 */
export function MorphGlass({
  corner,
  choice,
  control,
  style,
  kind = "panel",
  dark: onDark,
}: {
  corner: SharedValue<number>;
  choice: Choice;
  control: number;
  style?: StyleProp<ViewStyle>;
  kind?: GlassKind;
  /** Dark whatever the phone's theme, as over a photo. */
  dark?: boolean;
}) {
  const settings = useGlassSettings();
  const { still } = useLook();
  const real = useRealGlass();
  const scheme = useColorScheme();
  const dark = onDark || kind === "media" || scheme === "dark";
  const rounding = useAnimatedProps(() => ({ cornerRadius: corner.value }));
  const rounded = useAnimatedStyle(() => ({ borderRadius: corner.value }));
  if (!real || !MorphSurface) return <Animated.View style={[style, { backgroundColor: dark ? "#2c2c2e" : "#ffffff" }, rounded]} />;
  const { tint, ...material } = glassMaterial(settings, kind);
  return (
    <MorphSurface
      {...material}
      style={style}
      animatedProps={rounding}
      cornerRadius={corner.value}
      dark={dark}
      tintColor={colorOf(tint)}
      shadow
      choice={choice.count}
      choiceHeight={control}
      touchX={choice.x}
      touchY={choice.y}
      still={still}
    />
  );
}

/** The rail of the kit's switch and slider, empty and filled (controls/glass/tokens.ts). Its checkbox has the same blue. */
export const GLASS_BLUE = "#3291ff";
export const useGlassRail = () => ({ off: useColorScheme() === "dark" ? "#34353b" : "#c6c5c9", on: GLASS_BLUE });

/** The lens of a GlassTrackView, which places and opens it natively: here it gets only its look. */
export function TrackLens({ color }: { color: string }) {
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
        leans={false}
        still={still}
        merge={false}
      />
    </View>
  );
}

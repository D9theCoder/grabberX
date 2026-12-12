import { createContext, use, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { processColor, StyleSheet, useColorScheme, View } from "react-native";
import type { GestureResponderEvent, LayoutChangeEvent, ViewProps } from "react-native";
import Animated, { ReduceMotion, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { rubberBand } from "@/lib/motion-core";
import { GlassBackdropView, GlassSurfaceView } from "../../modules/liquid-glass";
import type { GlassBackdropProps } from "../../modules/liquid-glass";
import { glassMaterial } from "../core/glass-settings";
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

// A pressed button swells by this much, but never by more than this many points (glass-layer.tsx).
const PRESS_SCALE = 0.08;
const MAX_GROW = 6;
// The PC's hover springs: width and height bounce out of step, so the glass wobbles like a drop.
const SWELL_X = { stiffness: 17 * 17, damping: 2 * 0.42 * 17, reduceMotion: ReduceMotion.System };
const SWELL_Y = { stiffness: 12 * 12, damping: 2 * 0.34 * 12, reduceMotion: ReduceMotion.System };

/** PULL in engine.ts: held glass follows the finger a little way through a rubber band and swings back like gel. */
const PULL = {
  smallUntil: 72,
  smallReach: 4,
  smallReachPerPx: 0.15,
  reach: 3,
  reachPerPx: 0.04,
  reachMax: 10,
  resistance: 0.55,
  follow: 0.18,
  followPerPx: 5e-4,
  release: 0.5,
  releaseBounce: 0.42,
  stretch: 0.5,
  smallStretchMax: 0.2,
  stretchMax: 0.12,
};
const RELEASE = {
  stiffness: ((2 * Math.PI) / PULL.release) ** 2,
  damping: 2 * (1 - PULL.releaseBounce) * ((2 * Math.PI) / PULL.release),
  reduceMotion: ReduceMotion.System,
};
const followOf = (size: number) => {
  const omega = (2 * Math.PI) / (PULL.follow + PULL.followPerPx * size);
  return { stiffness: omega * omega, damping: 2 * omega, reduceMotion: ReduceMotion.System };
};
// A finger that moves less than this (dp) since the last update tells the rim light nothing new.
const TOUCH_STEP = 4;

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
  control?: boolean;
  shadow?: boolean;
  /** A colour of this piece's own, over the one in Settings. `strength` is from 0 to 1. */
  tint?: { color: string; strength: number };
  /** A white pill at rest that turns to a clear lens while `pressed`. Its owner handles the touches. */
  lens?: boolean;
  pressed?: boolean;
  /** Where the finger is, dp in the window, for the light of `pressed`. */
  touch?: { x: number; y: number };
  /** Each change lights it once, briefly (a lens landing). */
  flash?: number;
  /** A droplet at the trailing end: out (1) or in (0), `size` dp across, `room` dp left free for it. */
  drop?: { out: number; size: number; room: number };
  /** Off: it stays where it is under a finger (PULL), as `pull={false}` on the PC. */
  pull?: boolean;
};

/**
 * The material of the floating controls in Liquid Glass: it blurs, tints and bends what is behind it, as set in
 * Settings → Glass. `clear` is for glass over photos and video, `surface` for glass that holds content, `control`
 * for glass that is pressed. With the phone's high contrast text on, it is solid.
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
  shadow: _shadow,
  tint,
  lens: _lens,
  pressed: _pressed,
  touch: _touch,
  flash: _flash,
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
function StillGlass({ radius, clear, surface, shadow, tint, lens, pressed, touch, flash, drop, pull: _pull, style, children, ...props }: GlassProps) {
  return (
    <View {...props} style={[{ borderRadius: radius }, style]}>
      <Pane
        radius={radius}
        clear={clear}
        surface={surface}
        shadow={shadow}
        tint={tint}
        lens={lens}
        pressed={pressed}
        touch={touch}
        flash={flash}
        drop={drop}
        interactive={Boolean(pressed !== undefined)}
      />
      {children}
    </View>
  );
}

/** Glass that is pressed: it lights up and flashes where the finger is, swells, and follows the finger a little. */
function PressedGlass({
  radius,
  clear,
  surface,
  shadow,
  tint,
  drop,
  pull = true,
  style,
  children,
  onLayout,
  onTouchStart,
  onTouchMove,
  onTouchEnd,
  onTouchCancel,
  ...props
}: GlassProps) {
  const { stretch: stretches, pointerLight: lights } = useGlassSettings();
  const { still } = useLook();
  const [touch, setTouch] = useState(UNTOUCHED);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const swellX = useSharedValue(0);
  const swellY = useSharedValue(0);
  const pullX = useSharedValue(0);
  const pullY = useSharedValue(0);
  const start = useRef<{ x: number; y: number; lastX: number; lastY: number } | null>(null);
  const pulls = stretches && pull && !still;
  const swelling = useAnimatedStyle(() => {
    if (!stretches) return {};
    const { width, height } = size;
    const small = Math.max(width, height) <= PULL.smallUntil;
    const most = small ? PULL.smallStretchMax : PULL.stretchMax;
    // Along the pull it stretches, across it thins by the square root (PULL.stretch).
    const kx = width ? Math.min(most, (PULL.stretch * Math.abs(pullX.value)) / width) : 0;
    const ky = height ? Math.min(most, (PULL.stretch * Math.abs(pullY.value)) / height) : 0;
    return {
      transform: [
        { translateX: pullX.value },
        { translateY: pullY.value },
        { scaleX: (1 + swellX.value * Math.min(PRESS_SCALE, width ? MAX_GROW / width : 0)) * ((1 + kx) / Math.sqrt(1 + ky)) },
        { scaleY: (1 + swellY.value * Math.min(PRESS_SCALE, height ? MAX_GROW / height : 0)) * ((1 + ky) / Math.sqrt(1 + kx)) },
      ],
    };
  }, [stretches, size]);

  const press = (pressed: boolean, event: GestureResponderEvent) => {
    const { pageX, pageY } = event.nativeEvent;
    setTouch((current) => (pressed ? { pressed, x: pageX, y: pageY } : { ...current, pressed }));
    if (pressed) start.current = { x: pageX, y: pageY, lastX: pageX, lastY: pageY };
    else start.current = null;
    if (stretches) {
      swellX.value = withSpring(pressed ? 1 : 0, SWELL_X);
      swellY.value = withSpring(pressed ? 1 : 0, SWELL_Y);
    }
    if (!pressed && pulls) {
      pullX.value = withSpring(0, RELEASE);
      pullY.value = withSpring(0, RELEASE);
    }
  };

  const move = (event: GestureResponderEvent) => {
    const from = start.current;
    if (!from) return;
    const { pageX, pageY } = event.nativeEvent;
    if (pulls) {
      const { width, height } = size;
      const longest = Math.max(width, height);
      const small = longest <= PULL.smallUntil;
      const limit = small ? PULL.smallReach + PULL.smallReachPerPx * longest : Math.min(PULL.reachMax, PULL.reach + PULL.reachPerPx * longest);
      // Small glass follows the finger from where it pressed; larger glass only once the finger is past its edge.
      const { locationX, locationY } = event.nativeEvent;
      const dx = small ? pageX - from.x : locationX < 0 ? locationX : locationX > width ? locationX - width : 0;
      const dy = small ? pageY - from.y : locationY < 0 ? locationY : locationY > height ? locationY - height : 0;
      const follow = followOf(longest);
      pullX.value = withSpring(rubberBand(dx, limit, PULL.resistance), follow);
      pullY.value = withSpring(rubberBand(dy, limit, PULL.resistance), follow);
    }
    if (lights && Math.hypot(pageX - from.lastX, pageY - from.lastY) >= TOUCH_STEP) {
      from.lastX = pageX;
      from.lastY = pageY;
      setTouch({ pressed: true, x: pageX, y: pageY });
    }
  };

  return (
    <Animated.View
      {...props}
      onLayout={(event: LayoutChangeEvent) => {
        onLayout?.(event);
        const { width, height } = event.nativeEvent.layout;
        setSize((current) => (current.width === width && current.height === height ? current : { width, height }));
      }}
      onTouchStart={(event) => {
        onTouchStart?.(event);
        press(true, event);
      }}
      onTouchMove={(event) => {
        onTouchMove?.(event);
        move(event);
      }}
      onTouchEnd={(event) => {
        onTouchEnd?.(event);
        press(false, event);
      }}
      onTouchCancel={(event) => {
        onTouchCancel?.(event);
        press(false, event);
      }}
      style={[{ borderRadius: radius }, style, swelling]}
    >
      <Pane
        radius={radius}
        clear={clear}
        surface={surface}
        shadow={shadow}
        tint={tint}
        interactive={lights}
        pressed={touch.pressed}
        touch={touch}
        glows
        drop={drop}
        grouped
      />
      {children}
    </Animated.View>
  );
}

const UNTOUCHED = { pressed: false, x: 0, y: 0 };

/** The native glass itself, which lies behind what is drawn on it. */
function Pane({
  radius,
  clear,
  surface,
  shadow = true,
  tint,
  interactive = false,
  pressed = false,
  touch = UNTOUCHED,
  lens,
  flash,
  drop,
  glows,
  grouped,
}: Pick<GlassProps, "radius" | "clear" | "surface" | "shadow" | "tint" | "lens" | "pressed" | "touch" | "flash" | "drop"> & {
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
  const { tint: chosen, ...material } = glassMaterial(settings, clear ? "media" : surface ? "surface" : "control");
  const color = tint?.color ?? chosen;
  return (
    <GlassSurfaceView
      {...material}
      style={StyleSheet.absoluteFill}
      cornerRadius={radius}
      dark={Boolean(clear) || dark}
      tintColor={color ? (processColor(color) as number) : null}
      tintStrength={tint?.strength ?? 1}
      shadow={shadow}
      interactive={interactive && settings.pointerLight}
      pressed={pressed}
      touchX={touch.x}
      touchY={touch.y}
      glows={glows}
      leans={settings.pointerLight}
      lens={lens}
      flash={flash ?? 0}
      drop={drop?.out ?? 0}
      dropSize={drop?.size ?? 0}
      bodyInset={drop?.room ?? 0}
      still={still}
      group={grouped ? group : undefined}
      merge={settings.merge}
    />
  );
}

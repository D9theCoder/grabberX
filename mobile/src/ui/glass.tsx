import { useState } from "react";
import { processColor, StyleSheet, useColorScheme, View } from "react-native";
import type { GestureResponderEvent, LayoutChangeEvent, ViewProps } from "react-native";
import Animated, { ReduceMotion, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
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

// A pressed button swells by this much, but never by more than this many points (glass-layer.tsx).
const PRESS_SCALE = 0.08;
const MAX_GROW = 6;
// The PC's hover springs: width and height bounce out of step, so the glass wobbles like a drop.
const SWELL_X = { stiffness: 17 * 17, damping: 2 * 0.42 * 17, reduceMotion: ReduceMotion.System };
const SWELL_Y = { stiffness: 12 * 12, damping: 2 * 0.34 * 12, reduceMotion: ReduceMotion.System };

/**
 * The material of the floating controls in Liquid Glass: it blurs, tints and bends what is behind it, as set in
 * Settings → Glass. `clear` is for glass over photos and video, `surface` for glass that holds content, `control`
 * for glass that is pressed. With the phone's high contrast text on, it is solid.
 */
export function Glass({
  radius,
  clear,
  surface,
  control,
  shadow = true,
  tint,
  style,
  children,
  onLayout,
  onTouchStart,
  onTouchEnd,
  onTouchCancel,
  ...props
}: ViewProps & {
  radius: number;
  clear?: boolean;
  surface?: boolean;
  control?: boolean;
  shadow?: boolean;
  /** A colour of this piece's own, over the one in Settings. `strength` is from 0 to 1. */
  tint?: { color: string; strength: number };
}) {
  const { solid } = useLook();
  const settings = useGlassSettings();
  const dark = useColorScheme() === "dark";
  const [touch, setTouch] = useState({ pressed: false, x: 0, y: 0 });
  const [size, setSize] = useState({ width: 0, height: 0 });
  const swellX = useSharedValue(0);
  const swellY = useSharedValue(0);
  const stretches = Boolean(control) && settings.stretch;
  const swelling = useAnimatedStyle(() => {
    if (!stretches) return {};
    const { width, height } = size;
    return {
      transform: [
        { scaleX: 1 + swellX.value * Math.min(PRESS_SCALE, width ? MAX_GROW / width : 0) },
        { scaleY: 1 + swellY.value * Math.min(PRESS_SCALE, height ? MAX_GROW / height : 0) },
      ],
    };
  }, [stretches, size]);

  if (solid || !GlassSurfaceView) {
    return (
      <View
        {...props}
        onLayout={onLayout}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchCancel}
        style={[{ borderRadius: radius, backgroundColor: clear ? "#1c1c1e" : dark ? "#2c2c2e" : "#ffffff" }, style]}
      >
        {children}
      </View>
    );
  }

  const { tint: chosen, ...material } = glassMaterial(settings, clear ? "media" : surface ? "surface" : "control");
  const color = tint?.color ?? chosen;
  const lights = Boolean(control) && settings.pointerLight;

  const press = (pressed: boolean, event: GestureResponderEvent) => {
    if (!lights && !stretches) return;
    const { pageX, pageY } = event.nativeEvent;
    setTouch((current) => (pressed ? { pressed, x: pageX, y: pageY } : { ...current, pressed }));
    if (stretches) {
      swellX.value = withSpring(pressed ? 1 : 0, SWELL_X);
      swellY.value = withSpring(pressed ? 1 : 0, SWELL_Y);
    }
  };

  return (
    <Animated.View
      {...props}
      onLayout={(event: LayoutChangeEvent) => {
        onLayout?.(event);
        if (!stretches) return;
        const { width, height } = event.nativeEvent.layout;
        setSize((current) => (current.width === width && current.height === height ? current : { width, height }));
      }}
      onTouchStart={(event) => {
        onTouchStart?.(event);
        press(true, event);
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
      <GlassSurfaceView
        {...material}
        style={StyleSheet.absoluteFill}
        cornerRadius={radius}
        dark={Boolean(clear) || dark}
        tintColor={color ? (processColor(color) as number) : null}
        tintStrength={tint?.strength ?? 1}
        shadow={shadow}
        interactive={lights}
        pressed={touch.pressed}
        touchX={touch.x}
        touchY={touch.y}
      />
      {children}
    </Animated.View>
  );
}

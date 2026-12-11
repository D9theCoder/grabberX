import { BlurView } from "expo-blur";
import { createContext, use, useMemo, useState } from "react";
import type { RefObject } from "react";
import { Platform, StyleSheet, useColorScheme, View } from "react-native";
import type { ViewInstance, ViewProps } from "react-native";
import { useLook } from "./look";

type Target = RefObject<ViewInstance | null> | null;

/**
 * What the glass under it blurs. It is only ever provided beside the view it points at, never inside it: a blur
 * that contains itself crashes. Glass with nothing to blur draws a nearly opaque surface instead.
 */
export const Backdrop = createContext<Target>(null);

/** A ref for a BlurTargetView, and the target to hand to `Backdrop` once the view exists. */
export function useBackdrop() {
  const [node, setNode] = useState<ViewInstance | null>(null);
  const target = useMemo(() => (node ? { current: node } : null), [node]);
  return { ref: setNode, target };
}

// Before Android 12 a live blur is too slow to run over a scrolling grid.
const CAN_BLUR = Platform.OS !== "android" || Number(Platform.Version) >= 31;

/**
 * The material of the floating controls: blur, a tint and a bright rim. `clear` is for controls over photos and
 * video: it shows more of what is behind, over a 35% dim that keeps white icons readable on a bright picture.
 */
export function Glass({ radius, clear, style, children, ...props }: ViewProps & { radius: number; clear?: boolean }) {
  const target = use(Backdrop);
  const { solid } = useLook();
  const scheme = useColorScheme();
  const dark = clear || scheme === "dark";
  const blurs = CAN_BLUR && !solid && target !== null;
  const tint = clear
    ? solid
      ? "#1c1c1e"
      : "rgba(0,0,0,0.35)"
    : dark
      ? solid
        ? "#2c2c2e"
        : blurs
          ? "rgba(44,44,46,0.45)"
          : "rgba(44,44,46,0.94)"
      : solid
        ? "#ffffff"
        : blurs
          ? "rgba(255,255,255,0.45)"
          : "rgba(250,250,252,0.95)";
  return (
    <View {...props} style={[{ borderRadius: radius, boxShadow: clear ? undefined : "0 6px 24px rgba(0,0,0,0.14)" }, style]}>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.clip, { borderRadius: radius }]}>
        {blurs ? (
          <BlurView
            blurTarget={target}
            blurMethod="dimezisBlurViewSdk31Plus"
            intensity={clear ? 20 : 45}
            tint={dark ? "dark" : "light"}
            style={[StyleSheet.absoluteFill, { borderRadius: radius }]}
          />
        ) : null}
        <View style={[StyleSheet.absoluteFill, { backgroundColor: tint }]} />
        <View
          style={[
            StyleSheet.absoluteFill,
            styles.rim,
            {
              borderRadius: radius,
              borderColor: dark ? "rgba(255,255,255,0.14)" : "rgba(0,0,0,0.06)",
              borderTopColor: dark ? "rgba(255,255,255,0.28)" : "rgba(255,255,255,0.9)",
            },
          ]}
        />
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: "hidden" },
  rim: { borderWidth: 1 },
});

import { LinearGradient } from "expo-linear-gradient";
import { useState } from "react";
import type { ReactNode } from "react";
import { KeyboardAvoidingView, RefreshControl, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useUnderBar } from "./bar-title";
import { Backdrop } from "./glass";
import { useLook } from "./look";
import { useFullTabs, useTabSpace } from "./tab-space";
import { bars, space, useColors } from "./theme";

/**
 * A screen's frame. Classic stacks the header over the content. Liquid Glass lets the content fill the screen and
 * scroll under the header, which floats over it.
 *
 * `floating` is what lies over the content, and `keyboard` keeps the content clear of the keyboard. On a `still` screen
 * nothing scrolls under a bar, so nothing fades out there: its own buttons lie at the bottom. In Liquid Glass the page stays
 * sharp under both bars, so whatever floats there needs glass or a ground of its own.
 */
export function Screen({
  header,
  floating,
  keyboard,
  still,
  children,
}: {
  header?: ReactNode;
  floating?: ReactNode;
  keyboard?: boolean;
  still?: boolean;
  children: ReactNode;
}) {
  const { glass, solid } = useLook();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const tabSpace = useTabSpace();
  useFullTabs();

  return (
    <View style={styles.fill}>
      {/* What the glass over this screen shows. In both looks, so changing the look keeps the scroll position. */}
      <Backdrop active={glass && !solid} style={[styles.fill, { backgroundColor: colors.paper }]}>
        <View style={[styles.fill, { paddingTop: glass ? 0 : insets.top }]}>
          {glass ? null : header}
          {keyboard ? (
            // The tab bar is behind the keyboard, so its room isn't needed twice.
            <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={-tabSpace} style={styles.fill}>
              {children}
            </KeyboardAvoidingView>
          ) : (
            children
          )}
        </View>
      </Backdrop>
      {glass ? (
        <>
          {still ? null : solid ? <SolidEdges top={insets.top + bars.header} bottom={tabSpace} /> : <StatusEdge height={insets.top} />}
          {header ? (
            <View style={[styles.header, { top: insets.top }]} pointerEvents="box-none">
              {header}
            </View>
          ) : null}
        </>
      ) : null}
      {floating}
    </View>
  );
}

/** The ground goes on this far under the bar, and is gone this much further down. */
const EDGE_UNDER = 8;
const EDGE_FADE = 24;

/** With high contrast text nothing may show through round the floating controls, so the page ends on paper at both bars. */
function SolidEdges({ top: bar, bottom }: { top: number; bottom: number }) {
  const { paper } = useColors();
  const seen = useUnderBarOpacity();
  const height = bar + EDGE_UNDER + EDGE_FADE;
  return (
    <>
      <Animated.View pointerEvents="none" style={[styles.edge, { top: 0, height }, seen]}>
        <LinearGradient colors={[paper, paper, `${paper}00`] as const} locations={[0, (bar + EDGE_UNDER) / height, 1] as const} style={StyleSheet.absoluteFill} />
      </Animated.View>
      <LinearGradient pointerEvents="none" colors={[`${paper}00`, `${paper}b3`, `${paper}e6`] as const} style={[styles.edge, { bottom: 0, height: bottom + space.medium }]} />
    </>
  );
}

/** Keeps the clock readable over whatever scrolls under it, with nothing out of focus. */
function StatusEdge({ height }: { height: number }) {
  const { paper } = useColors();
  const seen = useUnderBarOpacity();
  return (
    <Animated.View pointerEvents="none" style={[styles.edge, { top: 0, height: height + space.small }, seen]}>
      <LinearGradient colors={[`${paper}cc`, `${paper}99`, `${paper}00`] as const} locations={[0, 0.6, 1] as const} style={StyleSheet.absoluteFill} />
    </Animated.View>
  );
}

/** There only while something is under the bar: a page at its top is never touched. */
function useUnderBarOpacity() {
  const under = useUnderBar();
  return useAnimatedStyle(() => ({ opacity: under ? under.value : 1 }), [under]);
}

/** How much of the top of a screen's content the floating header covers. Nothing in Classic. */
export function useTopSpace(): number {
  const { glass } = useLook();
  const insets = useSafeAreaInsets();
  return glass ? insets.top + bars.header : 0;
}

/** Pull to refresh. The spinner is for a pull; a refresh the app starts itself stays quiet. */
export function usePullRefresh(refresh: () => Promise<unknown>, enabled = true) {
  const { accent, surface } = useColors();
  const { material } = useLook();
  const top = useTopSpace();
  const [pulled, setPulled] = useState(false);
  const onRefresh = () => {
    setPulled(true);
    void refresh().finally(() => setPulled(false));
  };
  return <RefreshControl refreshing={pulled} enabled={enabled} colors={[accent]} progressBackgroundColor={material ? surface : undefined} progressViewOffset={top || undefined} onRefresh={onRefresh} />;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: { position: "absolute", left: 0, right: 0 },
  edge: { position: "absolute", left: 0, right: 0 },
});

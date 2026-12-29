import { LinearGradient } from "expo-linear-gradient";
import { useState } from "react";
import type { ReactNode } from "react";
import { KeyboardAvoidingView, RefreshControl, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GlassEdgeView } from "../../modules/liquid-glass";
import { Backdrop } from "./glass";
import { useLook } from "./look";
import { useFullTabs, useTabSpace } from "./tab-space";
import { bars, space, useColors } from "./theme";

/**
 * A screen's frame. Classic stacks the header over the content. Liquid Glass lets the content fill the screen and
 * scroll under the header, which floats over a fade of the paper colour.
 *
 * `floating` is what lies over the content, and `keyboard` keeps the content clear of the keyboard. On a `still` screen
 * nothing scrolls under a bar, so nothing fades out there: its own buttons lie at the bottom.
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
          {still ? null : (
            <>
              <TopEdge status={insets.top} height={insets.top + bars.header} />
              <BottomEdge height={tabSpace} />
            </>
          )}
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

/** How far out of focus the page is at the very top, dp. */
const EDGE_BLUR = 10;

/**
 * What keeps the status bar and the floating header readable over whatever scrolls up under them: it goes out of focus on
 * its way up, under a thin wash of the paper. Where the phone can't blur, or shows high contrast text, the paper covers
 * the status bar completely instead and fades out across the header's row. Both end where the content starts, so a title
 * at rest is never touched.
 */
function TopEdge({ status, height }: { status: number; height: number }) {
  const { paper } = useColors();
  const { solid } = useLook();
  const solidTo = height > 0 ? Math.min(status / height, 1) : 0;
  const fade = (at: number) => solidTo + (1 - solidTo) * at;
  if (GlassEdgeView && !solid) {
    return (
      <View pointerEvents="none" style={[styles.edge, { top: 0, height }]}>
        <GlassEdgeView blur={EDGE_BLUR} style={StyleSheet.absoluteFill} />
        <LinearGradient
          colors={[`${paper}b8`, `${paper}99`, `${paper}59`, `${paper}00`] as const}
          locations={[0, solidTo, fade(0.55), 1] as const}
          style={StyleSheet.absoluteFill}
        />
      </View>
    );
  }
  return (
    <LinearGradient
      pointerEvents="none"
      colors={[paper, paper, `${paper}cc`, `${paper}73`, `${paper}26`, `${paper}00`] as const}
      locations={[0, solidTo, fade(0.3), fade(0.6), fade(0.85), 1] as const}
      style={[styles.edge, { top: 0, height }]}
    />
  );
}

/** The fade above the tab bar, which floats over the content. */
function BottomEdge({ height }: { height: number }) {
  const { paper } = useColors();
  return (
    <LinearGradient
      pointerEvents="none"
      colors={[`${paper}00`, `${paper}b3`, `${paper}e6`] as const}
      style={[styles.edge, { bottom: 0, height: height + space.medium }]}
    />
  );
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

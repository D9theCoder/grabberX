import { LinearGradient } from "expo-linear-gradient";
import { useCallback, useState } from "react";
import type { ReactNode } from "react";
import { KeyboardAvoidingView, RefreshControl, StyleSheet, View } from "react-native";
import type { LayoutChangeEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Backdrop, Glass } from "./glass";
import { useLook } from "./look";
import { useFullTabs, useTabSpace } from "./tab-space";
import { bars, space, useColors } from "./theme";

/**
 * A screen's frame. Classic stacks the header over the content. Liquid Glass lets the content fill the screen and
 * scroll under the header, which floats with a soft fade behind it.
 *
 * `floating` is what lies over the content. `dock` holds the buttons pinned under a form; `keyboard` keeps both
 * clear of the keyboard.
 */
export function Screen({
  header,
  floating,
  dock,
  keyboard,
  children,
}: {
  header?: ReactNode;
  floating?: ReactNode;
  dock?: { content: ReactNode; onLayout: (event: LayoutChangeEvent) => void };
  keyboard?: boolean;
  children: ReactNode;
}) {
  const { glass, solid } = useLook();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const tabSpace = useTabSpace();
  useFullTabs();

  const content = (
    <>
      {children}
      {dock && !glass ? (
        <View style={[styles.dock, { borderTopColor: colors.line, paddingBottom: tabSpace + space.small }]}>{dock.content}</View>
      ) : null}
    </>
  );

  return (
    <View style={styles.fill}>
      {/* What the glass over this screen shows. In both looks, so changing the look keeps the scroll position. */}
      <Backdrop active={glass && !solid} style={[styles.fill, { backgroundColor: colors.paper }]}>
        <View style={[styles.fill, { paddingTop: glass ? 0 : insets.top }]}>
          {glass ? null : header}
          {keyboard ? (
            // The tab bar is behind the keyboard, so its room isn't needed twice.
            <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={-tabSpace} style={styles.fill}>
              {content}
            </KeyboardAvoidingView>
          ) : (
            content
          )}
        </View>
      </Backdrop>
      {glass ? (
        <>
          <ScrollEdge edge="top" height={insets.top + bars.header} />
          <ScrollEdge edge="bottom" height={tabSpace} />
          {header ? (
            <View style={[styles.header, { top: insets.top }]} pointerEvents="box-none">
              {header}
            </View>
          ) : null}
        </>
      ) : null}
      {glass && dock ? (
        <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={-tabSpace} style={[StyleSheet.absoluteFill, styles.bottom]} pointerEvents="box-none">
          <View onLayout={dock.onLayout} style={{ paddingBottom: tabSpace }} pointerEvents="box-none">
            <Glass surface radius={DOCK_RADIUS} style={styles.floatingDock}>
              {dock.content}
            </Glass>
          </View>
        </KeyboardAvoidingView>
      ) : null}
      {floating}
    </View>
  );
}

/** The fade that keeps floating controls readable over whatever scrolls under them. */
function ScrollEdge({ edge, height }: { edge: "top" | "bottom"; height: number }) {
  const { paper } = useColors();
  const colors = [`${paper}e6`, `${paper}b3`, `${paper}00`] as const;
  return (
    <LinearGradient
      pointerEvents="none"
      colors={edge === "top" ? colors : [colors[2], colors[1], colors[0]]}
      style={[styles.edge, edge === "top" ? { top: 0 } : { bottom: 0 }, { height: height + space.medium }]}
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
  const { accent } = useColors();
  const top = useTopSpace();
  const [pulled, setPulled] = useState(false);
  const onRefresh = () => {
    setPulled(true);
    void refresh().finally(() => setPulled(false));
  };
  return <RefreshControl refreshing={pulled} enabled={enabled} colors={[accent]} progressViewOffset={top || undefined} onRefresh={onRefresh} />;
}

/** The room a form leaves at its end for the floating dock. Zero in Classic, where the dock is below the form. */
export function useDockSpace() {
  const { glass } = useLook();
  const [height, setHeight] = useState(0);
  const onLayout = useCallback((event: LayoutChangeEvent) => setHeight(event.nativeEvent.layout.height), []);
  return { space: glass ? height : 0, onLayout };
}

const DOCK_RADIUS = 37;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bottom: { justifyContent: "flex-end" },
  header: { position: "absolute", left: 0, right: 0 },
  edge: { position: "absolute", left: 0, right: 0 },
  dock: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.screen, paddingTop: space.small, gap: 6 },
  floatingDock: { marginHorizontal: space.medium, padding: space.medium, paddingBottom: space.tight, gap: 6 },
});

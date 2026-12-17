import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { useLibrary } from "../state/library-context";
import { ProblemNotice } from "./bars";
import { Text } from "./text";
import { type, useColors } from "./theme";

/** How long "Running in detached mode" stays before it leaves on its own. */
export const DETACHED_NOTICE_MS = 3000;

/** Height of the Detached label under the status bar. */
const LABEL_HEIGHT = 22;

/** True while the phone runs without its PC: paired, but the PC does not answer. */
export function useDetached(): boolean {
  const { problem } = useLibrary();
  return problem?.kind === "unreachable";
}

/**
 * Puts a "Detached" label across the top of the tabs while the PC does not answer, and moves the screens down under
 * it by shrinking the top inset they see. The tree stays the same either way, so the tabs keep their place when the
 * label comes or goes. Sheets and the viewer are drawn over the whole app and still see the real inset.
 */
export function DetachedFrame({ children }: { children: ReactNode }) {
  const detached = useDetached();
  const { refresh, refreshing } = useLibrary();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const inner = detached ? { ...insets, top: 0 } : insets;
  return (
    <View style={styles.fill}>
      {detached ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Detached. The PC isn't answering. Tap to try again."
          onPress={() => void refresh()}
          style={[styles.label, { paddingTop: insets.top, height: insets.top + LABEL_HEIGHT, backgroundColor: colors.sunken, borderBottomColor: colors.line }]}
        >
          <View style={[styles.dot, { backgroundColor: colors.ink2 }]} />
          <Text style={[type.small, { color: colors.ink2 }]}>{refreshing ? "Detached, trying…" : "Detached"}</Text>
        </Pressable>
      ) : null}
      <SafeAreaInsetsContext.Provider value={inner}>
        <View style={styles.fill}>{children}</View>
      </SafeAreaInsetsContext.Provider>
    </View>
  );
}

/**
 * Says "Running in detached mode" with Try again each time the phone loses its PC, the app's opening included, and
 * takes it away after 3 s. The Detached label stays after it.
 */
export function DetachedNotice() {
  const detached = useDetached();
  const { refresh } = useLibrary();
  const [showing, setShowing] = useState(false);
  const was = useRef(false);
  useEffect(() => {
    if (detached && !was.current) setShowing(true);
    if (!detached) setShowing(false);
    was.current = detached;
  }, [detached]);
  useEffect(() => {
    if (!showing) return;
    const timer = setTimeout(() => setShowing(false), DETACHED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [showing]);
  if (!showing) return null;
  return <ProblemNotice message={{ text: "Running in detached mode", action: { label: "Try again", onPress: () => void refresh() } }} />;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  label: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
});

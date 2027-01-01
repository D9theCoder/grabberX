/** How the app says that it runs without its PC, or without any connection: a label in every screen's header. */
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { useLibrary } from "../state/library-context";
import { onlineNow } from "../state/network";
import { ProblemNotice } from "./bars";
import { Glass } from "./glass";
import { Text } from "./text";
import { space, type, useColors } from "./theme";

/** How long "Running in detached mode" stays before it leaves on its own. */
export const DETACHED_NOTICE_MS = 3000;

const PILL = 32;

/** True while the phone runs without its PC: paired, but the PC does not answer. */
export function useDetached(): boolean {
  const { problem } = useLibrary();
  return problem?.kind === "unreachable";
}

/** "Detached" or "Offline", and the way to try again; null while the PC answers. */
export function useConnectionLabel(): { text: string; spoken: string; retry: () => void } | null {
  const detached = useDetached();
  const { offline, refresh } = useLibrary();
  // Only a try the person asked for is said: the app tries by itself every few seconds, and the label must hold still.
  const [trying, setTrying] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (!detached) return null;
  return {
    text: trying ? "Retrying…" : offline ? "Offline" : "PC away",
    spoken: offline ? "Offline. There is no connection. Tap to try again." : "PC away. Your PC isn't answering. Tap to try again.",
    retry: () => {
      setTrying(true);
      void refresh().finally(() => mounted.current && setTrying(false));
    },
  };
}

type Label = NonNullable<ReturnType<typeof useConnectionLabel>>;

/** `hitSlop` makes up for how small it is; whoever holds it gives it the room. */
export function ConnectionLabel({ label, style }: { label: Label; style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label.spoken} hitSlop={12} onPress={label.retry} style={style}>
      <Text numberOfLines={1} style={[type.small, { color: colors.ink2 }]}>
        {label.text}
      </Text>
    </Pressable>
  );
}

/** The label on glass of its own, as photos scroll under Liquid Glass's header. */
export function ConnectionPill({ label }: { label: Label }) {
  return (
    <Glass radius={PILL / 2} style={styles.pill}>
      <ConnectionLabel label={label} style={styles.inPill} />
    </Glass>
  );
}

/**
 * Says that the PC can't be reached, with Try again each time the phone loses its PC, the app's opening included, and
 * takes it away after 3 s. The PC away label stays after it. Without any connection Offline opens instead, and the
 * notice would only be in its way.
 */
export function DetachedNotice() {
  const detached = useDetached();
  const { refresh, offline } = useLibrary();
  const [showing, setShowing] = useState(false);
  const was = useRef(false);
  useEffect(() => {
    if (detached && !was.current && onlineNow() !== false) setShowing(true);
    if (!detached) setShowing(false);
    was.current = detached;
  }, [detached]);
  useEffect(() => {
    if (!showing) return;
    const timer = setTimeout(() => setShowing(false), DETACHED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [showing]);
  if (!showing || offline) return null;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <ProblemNotice message={{ text: "Your PC can't be reached", action: { label: "Try again", onPress: () => void refresh() } }} />
    </View>
  );
}

const styles = StyleSheet.create({
  pill: { height: PILL },
  inPill: { height: PILL, justifyContent: "center", paddingHorizontal: space.medium },
});
